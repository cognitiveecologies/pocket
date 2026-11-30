import { Router } from 'express';
import { z } from 'zod';

import * as store from '../store.ts';

export const scrapsRouter = Router();

const ListQuery = z.object({
  pocketId: z.string().nullable().optional(),
  q: z.string().optional(),
  kind: z.enum(['text', 'link', 'image', 'file']).optional(),
  order: z.enum(['newest', 'oldest']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

/** The document view's data source — one big searchable list. */
scrapsRouter.get('/', (req, res) => {
  const parsed = ListQuery.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid query.' }); return; }
  const { pocketId, ...rest } = parsed.data;
  res.json(store.listScraps({ pocketId: pocketId === 'null' ? null : pocketId, ...rest }));
});

scrapsRouter.get('/:id', (req, res) => {
  const scrap = store.getScrap(req.params.id);
  if (!scrap) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  res.json(scrap);
});

scrapsRouter.patch('/:id', (req, res) => {
  const parsed = z.object({
    pocketId: z.string().nullable().optional(),
    title: z.string().nullable().optional(),
    body: z.string().optional(),
    note: z.string().nullable().optional(),
    // Replaces the full item list — used by the per-item remove button, since
    // there's no independent value in a single-row PATCH for something this
    // small-scale.
    items: z.array(z.object({
      name: z.string(),
      detail: z.string().nullable(),
      tags: z.array(z.string()),
      date: z.string().nullable(),
    })).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid scrap update.' }); return; }
  const { items, ...scrapPatch } = parsed.data;
  const scrap = store.updateScrap(req.params.id, scrapPatch);
  if (!scrap) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  if (items) store.replaceListItems(req.params.id, items);
  res.json(items ? store.getScrap(req.params.id) : scrap);
});

scrapsRouter.delete('/:id', (req, res) => {
  if (!store.getScrap(req.params.id)) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  store.softDeleteScrap(req.params.id);
  res.json({ ok: true });
});

/** Appends one new row to this list — the "just paste a name, add it to that list" action, no source scrap involved. */
scrapsRouter.post('/:id/items', (req, res) => {
  const parsed = z.object({
    name: z.string().min(1),
    detail: z.string().nullable().optional(),
    tags: z.array(z.string()).optional(),
    date: z.string().nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid item.' }); return; }
  const scrap = store.appendListItem(req.params.id, {
    name: parsed.data.name, detail: parsed.data.detail ?? null, tags: parsed.data.tags ?? [], date: parsed.data.date ?? null,
  });
  if (!scrap) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  res.status(201).json(scrap);
});

/** Folds this scrap into its suggested running list and removes it — see store.mergeScrapItems. */
scrapsRouter.post('/:id/merge', (req, res) => {
  const scrap = store.getScrap(req.params.id);
  if (!scrap) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  if (!scrap.suggestedMergeScrapId) { res.status(400).json({ error: 'This scrap has no merge suggestion.' }); return; }
  const merged = store.mergeScrapItems(req.params.id, scrap.suggestedMergeScrapId);
  if (!merged) { res.status(404).json({ error: 'The suggested list no longer exists.' }); return; }
  res.json(merged);
});

/** Keeps this scrap as its own note — the suggestion just stops being shown. */
scrapsRouter.post('/:id/dismiss-merge', (req, res) => {
  if (!store.getScrap(req.params.id)) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  store.dismissMergeSuggestion(req.params.id);
  res.json({ ok: true });
});

/** Marks this scrap as handled by an external app — e.g. a notes app that adopted it. Idempotent. */
scrapsRouter.post('/:id/processed', (req, res) => {
  const parsed = z.object({ by: z.string().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid request.' }); return; }
  const scrap = store.markScrapProcessed(req.params.id, parsed.data.by);
  if (!scrap) { res.status(404).json({ error: 'Scrap not found.' }); return; }
  res.json(scrap);
});

/** Marks scraps as looked at — called when a lens or the map opens them. */
scrapsRouter.post('/touch', (req, res) => {
  const parsed = z.object({ ids: z.array(z.string()).min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Invalid ids.' }); return; }
  store.touchScraps(parsed.data.ids);
  res.json({ ok: true });
});

scrapsRouter.get('/meta/tags', (req, res) => {
  const pocketId = typeof req.query.pocketId === 'string' ? req.query.pocketId : undefined;
  res.json(store.listTags(pocketId));
});

scrapsRouter.get('/meta/entities', (req, res) => {
  const pocketId = typeof req.query.pocketId === 'string' ? req.query.pocketId : undefined;
  res.json(store.listEntities(pocketId));
});
