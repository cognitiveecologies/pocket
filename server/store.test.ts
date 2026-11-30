import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, openDb } from './db.ts';
import * as store from './store.ts';

beforeEach(() => {
  closeDb();
  openDb(':memory:');
});

describe('pockets', () => {
  it('seeds three starter pockets', () => {
    const pockets = store.listPockets();
    expect(pockets.map((p) => p.name)).toEqual(['Thesis', 'Creative Writing', 'Work']);
  });

  it('creates and archives a pocket', () => {
    const pocket = store.createPocket({ name: 'Garden' });
    expect(store.listPockets().some((p) => p.id === pocket.id)).toBe(true);
    store.archivePocket(pocket.id);
    expect(store.listPockets().some((p) => p.id === pocket.id)).toBe(false);
    expect(store.getPocket(pocket.id)?.archivedAt).toBeTruthy();
  });
});

describe('scraps', () => {
  it('captures a text scrap and finds it via FTS search', () => {
    store.createScrap({ pocketId: null, kind: 'text', body: 'A falling star lands in a pocket' });
    store.createScrap({ pocketId: null, kind: 'text', body: 'Completely unrelated thought about lunch' });

    const { scraps, total } = store.listScraps({ q: 'falling star' });
    expect(total).toBe(1);
    expect(scraps[0].body).toContain('falling star');
  });

  it('counts a scrap toward its pocket and drops it on soft delete', () => {
    const pocket = store.createPocket({ name: 'Test pocket' });
    const scrap = store.createScrap({ pocketId: pocket.id, kind: 'text', body: 'hello' });
    expect(store.getPocket(pocket.id)?.scrapCount).toBe(1);

    store.softDeleteScrap(scrap.id);
    expect(store.getPocket(pocket.id)?.scrapCount).toBe(0);
    expect(store.getScrap(scrap.id)?.deletedAt).toBeTruthy();
    expect(store.listScraps({ pocketId: pocket.id }).scraps).toHaveLength(0);
  });

  it('resets enrich_status and drops the embedding when the body is edited', () => {
    const scrap = store.createScrap({ pocketId: null, kind: 'text', body: 'original text' });
    store.saveEnrichment(scrap.id, { summary: 'a summary', tags: ['a'], entities: [], suggestedPocketId: null, model: 'test' });
    store.saveEmbedding(scrap.id, Float32Array.from([0.1, 0.2, 0.3]), 'test-model');
    expect(store.getScrap(scrap.id)?.enrichStatus).toBe('done');

    store.updateScrap(scrap.id, { body: 'a completely different thought' });
    expect(store.getScrap(scrap.id)?.enrichStatus).toBe('pending');
    expect(store.getEmbedding(scrap.id)).toBeNull();
  });

  it('orders forgottenScraps oldest-seen first', () => {
    const a = store.createScrap({ pocketId: null, kind: 'text', body: 'a' });
    const b = store.createScrap({ pocketId: null, kind: 'text', body: 'b' });
    store.touchScraps([b.id]); // b looked at just now; a stays untouched and older
    const forgotten = store.forgottenScraps({ limit: 10 });
    expect(forgotten[0].id).toBe(a.id);
  });

  it('filters by date range and kind', () => {
    const pocket = store.createPocket({ name: 'Dates' });
    store.createScrap({ pocketId: pocket.id, kind: 'text', body: 'in range' });
    const results = store.filterScraps({ pocketId: pocket.id, kind: 'text', from: '2000-01-01', to: '2999-01-01' });
    expect(results).toHaveLength(1);
    expect(store.filterScraps({ pocketId: pocket.id, kind: 'image' })).toHaveLength(0);
  });

  it('preserves the requested ordering in getScraps and drops unknown/deleted ids', () => {
    const a = store.createScrap({ pocketId: null, kind: 'text', body: 'a' });
    const b = store.createScrap({ pocketId: null, kind: 'text', body: 'b' });
    store.softDeleteScrap(b.id);
    const result = store.getScraps([b.id, 'not-a-real-id', a.id]);
    expect(result.map((s) => s.id)).toEqual([a.id]);
  });
});

describe('lenses', () => {
  it('saves and retrieves a lens with its groups intact', () => {
    const a = store.createScrap({ pocketId: null, kind: 'text', body: 'a' });
    const lens = store.saveLens({
      pocketId: null, prompt: 'test prompt', title: 'Test lens', kind: 'adhoc',
      groups: [{ heading: 'Group 1', note: null, scrapIds: [a.id], itemRefs: [] }],
    });
    const fetched = store.getLens(lens.id);
    expect(fetched?.groups[0].scrapIds).toEqual([a.id]);
  });
});

describe('extraction / list items', () => {
  it('attaches a list of items to one scrap and keeps the raw body distinct from the extracted body', () => {
    const scrap = store.createScrap({
      pocketId: null, kind: 'text', title: 'Night trains that book up before Jan 1',
      body: "- **Harbour Line** — opens ~Dec 16 _(coastal)_\n- **Summit Express** — opens ~Dec 17-19 _(mountain)_",
      rawBody: 'A whole rambling AI message that listed a dozen night trains somewhere in the middle...',
    });
    store.replaceListItems(scrap.id, [
      { name: 'Harbour Line', detail: 'opens ~Dec 16', tags: ['coastal'], date: '2026-12-16' },
      { name: 'Summit Express', detail: 'opens ~Dec 17-19', tags: ['mountain'], date: null },
    ]);

    const fetched = store.getScrap(scrap.id)!;
    expect(fetched.items.map((i) => i.name)).toEqual(['Harbour Line', 'Summit Express']);
    expect(fetched.items[0].date).toBe('2026-12-16');
    expect(fetched.rawBody).not.toBe(fetched.body);
  });

  it('replaceListItems replaces the full set rather than appending', () => {
    const scrap = store.createScrap({ pocketId: null, kind: 'text', title: 'Redo me', body: '' });
    store.replaceListItems(scrap.id, [{ name: 'First draft', detail: null, tags: [], date: null }]);
    store.replaceListItems(scrap.id, [
      { name: 'Real item one', detail: null, tags: [], date: null },
      { name: 'Real item two', detail: null, tags: [], date: null },
    ]);

    const fetched = store.getScrap(scrap.id)!;
    expect(fetched.items.map((i) => i.name)).toEqual(['Real item one', 'Real item two']);
  });

  it('finds an item by keyword across name/detail/tags, excluding a mismatched one', () => {
    const note = store.createScrap({ pocketId: null, kind: 'text', title: 'Night trains', body: '' });
    store.replaceListItems(note.id, [
      { name: 'Saltflat Sleeper', detail: 'Two-berth cabins by the sea', tags: ['coastal', 'sleeper'], date: '2026-12-31' },
      { name: 'Pinewood Night Mail', detail: 'Forest stops', tags: ['forest', 'slow'], date: '2026-12-20' },
    ]);

    const matches = store.searchListItems({ keywords: ['coastal'] });
    expect(matches.map((m) => m.name)).toEqual(['Saltflat Sleeper']);
  });

  it('excludes items whose date has already passed when dateFrom is set', () => {
    const note = store.createScrap({ pocketId: null, kind: 'text', title: 'Mixed dates', body: '' });
    store.replaceListItems(note.id, [
      { name: 'Still open', detail: null, tags: [], date: '2999-01-01' },
      { name: 'Long closed', detail: null, tags: [], date: '2000-01-01' },
    ]);

    const matches = store.searchListItems({ dateFrom: '2026-01-01' });
    expect(matches.map((m) => m.name)).toEqual(['Still open']);
  });

  it('orders items by soonest date, with no-date entries last', () => {
    const note = store.createScrap({ pocketId: null, kind: 'text', title: 'Dates', body: '' });
    store.replaceListItems(note.id, [
      { name: 'Rolling', detail: null, tags: [], date: null },
      { name: 'Soon', detail: null, tags: [], date: '2026-10-01' },
      { name: 'Later', detail: null, tags: [], date: '2027-01-01' },
    ]);

    const matches = store.searchListItems({});
    expect(matches.map((m) => m.name)).toEqual(['Soon', 'Later', 'Rolling']);
  });

  it('excludes items belonging to a soft-deleted scrap', () => {
    const scrap = store.createScrap({ pocketId: null, kind: 'text', title: 'Going away', body: '' });
    store.replaceListItems(scrap.id, [{ name: 'Orphan', detail: null, tags: [], date: null }]);
    store.softDeleteScrap(scrap.id);

    const matches = store.searchListItems({ keywords: ['Orphan'] });
    expect(matches).toEqual([]);
  });
});

describe('running lists (merge suggestions)', () => {
  it('finds an existing list scoped to its pocket, with a sample of its tags', () => {
    const pocket = store.createPocket({ name: 'Work' });
    const other = store.createPocket({ name: 'Elsewhere' });

    const list = store.createScrap({ pocketId: pocket.id, kind: 'text', title: 'Museums to visit', body: '' });
    store.replaceListItems(list.id, [
      { name: 'Clock Museum', detail: null, tags: ['clocks', 'small'], date: null },
      { name: 'Print Room', detail: null, tags: ['art'], date: null },
    ]);
    // A list in a different pocket shouldn't show up as a candidate here.
    const elsewhere = store.createScrap({ pocketId: other.id, kind: 'text', title: 'Unrelated list', body: '' });
    store.replaceListItems(elsewhere.id, [{ name: 'Something', detail: null, tags: [], date: null }]);

    const candidates = store.findExistingLists(pocket.id);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].title).toBe('Museums to visit');
    expect(candidates[0].itemCount).toBe(2);
    expect(candidates[0].sampleTags.sort()).toEqual(['art', 'clocks', 'small']);
  });

  it('excludes a scrap with no items from the candidate list', () => {
    const pocket = store.createPocket({ name: 'Work' });
    store.createScrap({ pocketId: pocket.id, kind: 'text', title: 'Just a plain note', body: 'hello' });
    expect(store.findExistingLists(pocket.id)).toEqual([]);
  });

  it('merges a new scrap into its target: appends items, keeps target numbering, removes the source', () => {
    const target = store.createScrap({ pocketId: null, kind: 'text', title: 'Museums to visit', body: 'Running list.' });
    store.replaceListItems(target.id, [{ name: 'Clock Museum', detail: null, tags: ['clocks'], date: null }]);

    const source = store.createScrap({ pocketId: null, kind: 'text', title: 'More museums', body: 'Two more I found.' });
    store.replaceListItems(source.id, [
      { name: 'Salt Museum', detail: null, tags: ['salt'], date: '2027-01-01' },
      { name: 'Tram Museum', detail: null, tags: ['trams'], date: null },
    ]);

    const merged = store.mergeScrapItems(source.id, target.id);
    expect(merged?.id).toBe(target.id);
    expect(merged?.items.map((i) => i.name)).toEqual(['Clock Museum', 'Salt Museum', 'Tram Museum']);
    expect(merged?.items.map((i) => i.position)).toEqual([0, 1, 2]);
    expect(merged?.body).toContain('Running list.');
    expect(merged?.body).toContain('Two more I found.');
    expect(store.getScrap(source.id)).toBeNull();
  });

  it('resolves the merge target title live and drops it once the target is gone', () => {
    const target = store.createScrap({ pocketId: null, kind: 'text', title: 'Museums to visit', body: '' });
    const source = store.createScrap({
      pocketId: null, kind: 'text', title: 'More museums', body: '', suggestedMergeScrapId: target.id,
    });

    expect(store.getScrap(source.id)?.suggestedMergeTitle).toBe('Museums to visit');

    store.softDeleteScrap(target.id);
    expect(store.getScrap(source.id)?.suggestedMergeTitle).toBeNull();
  });

  it('dismissing a merge suggestion clears it without touching the scrap otherwise', () => {
    const target = store.createScrap({ pocketId: null, kind: 'text', title: 'Museums to visit', body: '' });
    const source = store.createScrap({
      pocketId: null, kind: 'text', title: 'More museums', body: 'keep me', suggestedMergeScrapId: target.id,
    });

    store.dismissMergeSuggestion(source.id);
    const fetched = store.getScrap(source.id)!;
    expect(fetched.suggestedMergeScrapId).toBeNull();
    expect(fetched.title).toBe('More museums');
    expect(fetched.body).toBe('keep me');
  });

  it('a plain keyword search finds a scrap through one of its items, not just its own title/body', () => {
    const scrap = store.createScrap({ pocketId: null, kind: 'text', title: 'Night trains that book up before Jan 1', body: 'Context blurb with no train names in it.' });
    store.replaceListItems(scrap.id, [{ name: 'Umbrella Mountain Railway', detail: null, tags: [], date: null }]);

    const { scraps } = store.listScraps({ q: 'Umbrella Mountain' });
    expect(scraps.map((s) => s.id)).toEqual([scrap.id]);
  });

  it('appendListItem adds one row onto the end without touching the rest', () => {
    const list = store.createScrap({ pocketId: null, kind: 'text', title: 'Museums to visit', body: '' });
    store.replaceListItems(list.id, [{ name: 'Clock Museum', detail: null, tags: ['clocks'], date: null }]);

    const updated = store.appendListItem(list.id, { name: 'Museum of Small Boats', detail: null, tags: [], date: '2027-02-15' });

    expect(updated?.items.map((i) => i.name)).toEqual(['Clock Museum', 'Museum of Small Boats']);
    expect(updated?.items[0].tags).toEqual(['clocks']);
    expect(updated?.items[1].position).toBe(1);
    expect(updated?.items[1].date).toBe('2027-02-15');
  });

  it('appendListItem returns null for a scrap that does not exist', () => {
    expect(store.appendListItem('does-not-exist', { name: 'x', detail: null, tags: [], date: null })).toBeNull();
  });

  it('mergeScrapItems synthesizes one row from a source that has no items of its own (a plain short paste)', () => {
    const target = store.createScrap({ pocketId: null, kind: 'text', title: 'Museums to visit', body: '' });
    store.replaceListItems(target.id, [{ name: 'Clock Museum', detail: null, tags: [], date: null }]);
    // A plain short capture: no title, body is just the pasted name.
    const source = store.createScrap({ pocketId: null, kind: 'text', body: 'Museum of Small Boats' });

    const merged = store.mergeScrapItems(source.id, target.id);
    expect(merged?.items.map((i) => i.name)).toEqual(['Clock Museum', 'Museum of Small Boats']);
    expect(merged?.items[1].detail).toBeNull();
    expect(store.getScrap(source.id)).toBeNull();
  });
});

describe('runs', () => {
  it('summarizes credential usage', () => {
    store.recordRun('enrich', 'subscription', null, 'success', 0);
    store.recordRun('sort', 'api', 'ANTHROPIC_API_KEY', 'success', 0.01);
    const summary = store.getRunSummary();
    expect(summary.total).toBe(2);
    expect(summary.onSubscription).toBe(1);
    expect(summary.onApiKey).toBe(1);
  });
});
