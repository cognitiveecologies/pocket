import { Router } from 'express';
import { z } from 'zod';

import * as store from '../store.ts';

export const lensesRouter = Router();

lensesRouter.get('/', (req, res) => {
  const parsed = z.object({
    pocketId: z.string().nullable().optional(),
    kind: z.enum(['suggested', 'saved', 'adhoc']).optional(),
  }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid query.' }); return; }
  const pocketId = parsed.data.pocketId === 'null' || parsed.data.pocketId === undefined ? null : parsed.data.pocketId;
  res.json(store.listLenses(pocketId, parsed.data.kind));
});

lensesRouter.get('/:id', (req, res) => {
  const lens = store.getLens(req.params.id);
  if (!lens) { res.status(404).json({ error: 'Lens not found.' }); return; }
  // An itemRef's parent scrap has to come along too — the client reads the
  // live item off the fetched scrap's own `.items`, it isn't sent separately.
  const ids = lens.groups.flatMap((g) => [...g.scrapIds, ...g.itemRefs.map((r) => r.scrapId)]);
  const scraps = store.getScraps(ids);
  res.json({ lens, scraps });
});

/** Saves an ad-hoc sort result as a pinned, re-openable lens. */
lensesRouter.post('/:id/save', (req, res) => {
  const lens = store.getLens(req.params.id);
  if (!lens) { res.status(404).json({ error: 'Lens not found.' }); return; }
  const saved = store.saveLens({ pocketId: lens.pocketId, prompt: lens.prompt, title: lens.title, kind: 'saved', groups: lens.groups });
  res.status(201).json(saved);
});

lensesRouter.delete('/:id', (req, res) => {
  if (!store.getLens(req.params.id)) { res.status(404).json({ error: 'Lens not found.' }); return; }
  store.deleteLens(req.params.id);
  res.json({ ok: true });
});
