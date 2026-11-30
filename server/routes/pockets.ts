import { Router } from 'express';
import { z } from 'zod';

import * as store from '../store.ts';
import { ensureSuggestedLenses } from '../ai/lenses.ts';

export const pocketsRouter = Router();

pocketsRouter.get('/', (_req, res) => {
  res.json(store.listPockets());
});

pocketsRouter.post('/', (req, res) => {
  const parsed = z.object({
    name: z.string().min(1).max(80),
    description: z.string().max(500).nullable().optional(),
    hue: z.number().int().min(0).max(360).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Every pocket needs a name.' }); return; }
  res.status(201).json(store.createPocket(parsed.data));
});

pocketsRouter.patch('/:id', (req, res) => {
  const parsed = z.object({
    name: z.string().min(1).max(80).optional(),
    description: z.string().max(500).nullable().optional(),
    hue: z.number().int().min(0).max(360).optional(),
    sortOrder: z.number().int().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid pocket update.' }); return; }
  const pocket = store.updatePocket(req.params.id, parsed.data);
  if (!pocket) { res.status(404).json({ error: 'Pocket not found.' }); return; }
  res.json(pocket);
});

pocketsRouter.post('/:id/archive', (req, res) => {
  if (!store.getPocket(req.params.id)) { res.status(404).json({ error: 'Pocket not found.' }); return; }
  store.archivePocket(req.params.id);
  res.json({ ok: true });
});

/** Cached suggested sorts for this pocket, refreshing them first if stale. */
pocketsRouter.get('/:id/suggested-lenses', async (req, res) => {
  if (!store.getPocket(req.params.id)) { res.status(404).json({ error: 'Pocket not found.' }); return; }
  const force = req.query.refresh === 'true';
  try {
    res.json(await ensureSuggestedLenses(req.params.id, force));
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});
