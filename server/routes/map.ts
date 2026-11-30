import { Router } from 'express';

import * as store from '../store.ts';
import { placeNewScraps, recomputeMap } from '../map/layout.ts';

export const mapRouter = Router();

mapRouter.get('/', (req, res) => {
  const pocketId = typeof req.query.pocketId === 'string' ? req.query.pocketId : undefined;
  res.json(store.getMapData(pocketId));
});

/** Full recompute: UMAP + clustering + edges + Claude naming the clusters. */
mapRouter.post('/recompute', async (_req, res) => {
  try {
    res.json(await recomputeMap());
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

/** Cheap placement for scraps embedded since the last full recompute. */
mapRouter.post('/place-new', (_req, res) => {
  res.json({ placed: placeNewScraps() });
});
