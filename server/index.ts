import express from 'express';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';

import { DATA_DIR, UPLOADS_DIR, getSetting, openDb, setSetting } from './db.ts';
import * as store from './store.ts';
import { pocketsRouter } from './routes/pockets.ts';
import { scrapsRouter } from './routes/scraps.ts';
import { captureRouter } from './routes/capture.ts';
import { extractRouter } from './routes/extract.ts';
import { sortRouter } from './routes/sort.ts';
import { lensesRouter } from './routes/lenses.ts';
import { mapRouter } from './routes/map.ts';
import { anthropicKey } from './config.ts';
import { drainOnce, startEnrichmentQueue } from './ai/enrich.ts';
import { placeNewScraps, recomputeMap } from './map/layout.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
// Deliberately NOT `PORT`: that belongs to Vite, and the API silently binding
// to the same port is a maddening thing to debug.
const PORT = Number(process.env.API_PORT ?? 5978);

openDb();

const app = express();
app.use(express.json({ limit: '4mb' }));
app.use('/uploads', express.static(UPLOADS_DIR));

/* ---------------------------------------------------------------- *
 * API
 * ---------------------------------------------------------------- */

app.use('/api/pockets', pocketsRouter);
app.use('/api/scraps', scrapsRouter);
app.use('/api/capture', captureRouter);
app.use('/api/extract', extractRouter);
app.use('/api/sort', sortRouter);
app.use('/api/lenses', lensesRouter);
app.use('/api/map', mapRouter);

app.get('/api/runs', (_req, res) => {
  res.json(store.getRunSummary());
});

/** Manual "enrich now" — mostly for the settings page and smoke testing. */
app.post('/api/enrich/run-now', async (_req, res) => {
  res.json(await drainOnce());
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    scrapCount: store.countScraps(),
    apiFallbackAvailable: anthropicKey() !== null,
  });
});

/* ---------------------------------------------------------------- *
 * Client
 * ---------------------------------------------------------------- */

const DIST = resolve(ROOT, 'dist');
if (existsSync(DIST)) {
  app.use(express.static(DIST));
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) { next(); return; }
    res.sendFile(resolve(DIST, 'index.html'));
  });
}

/* ---------------------------------------------------------------- *
 * Errors
 * ---------------------------------------------------------------- */

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[error]', err);
  res.status(500).json({ error: err.message });
});

/** The address to open on your phone while you're on the same Wi-Fi. */
function lanAddress(): string | null {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address;
    }
  }
  return null;
}

const server = app.listen(PORT, '0.0.0.0', () => {
  const lan = lanAddress();
  console.log(`\n  Pocket is open — ${store.countScraps()} scraps saved.\n`);
  console.log(`    on this Mac   http://localhost:${PORT}`);
  if (lan) console.log(`    on your phone http://${lan}:${PORT}   (same Wi-Fi, Mac awake)`);
  if (!existsSync(DIST)) console.log(`\n    dev mode — the UI is served by Vite on :5973`);
  console.log('');

  // The tagging queue: constant, cheap, never blocks a capture.
  startEnrichmentQueue();

  // After each enrichment pass, place any newly-embedded scraps on the map
  // immediately (cheap — nearest-neighbor placement, no UMAP). Separately,
  // once the pocket has grown by 20 scraps since the last full recompute,
  // kick off the expensive UMAP + clustering + naming pass in the background.
  setInterval(() => {
    void (async () => {
      const placed = placeNewScraps();
      if (placed === 0) return;
      const lastRecomputeCount = Number(getSetting('last_recompute_count') ?? '0');
      if (store.countScraps() - lastRecomputeCount >= 20) {
        try {
          await recomputeMap();
          setSetting('last_recompute_count', String(store.countScraps()));
        } catch (error) {
          console.error('[map] recompute failed:', (error as Error).message);
        }
      }
    })();
  }, 15_000);

  console.log(`    data          ${DATA_DIR}`);
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\n  Port ${PORT} is already in use — Pocket is probably already running.\n` +
        `  Close the other copy, or start this one with a different port:\n\n` +
        `      API_PORT=5979 npm run dev\n`,
    );
    process.exit(1);
  }
  throw err;
});
