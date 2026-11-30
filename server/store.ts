import { getDb, newId, now, plainAll } from './db.ts';
import type {
  Constellation, Enrichment, Lens, LensGroup, LensKind, ListItem, MapData, MapEdge, MapStar,
  Pocket, RunCredential, RunPurpose, RunSummary, Scrap, ScrapKind,
} from '../shared/types.ts';

/** All SQL lives here. Routes and the AI layer only ever call these functions. */

/* ------------------------------------------------------------------ *
 * Rows (as SQLite actually returns them) -> shared types
 * ------------------------------------------------------------------ */

interface PocketRow {
  id: string; name: string; description: string | null; hue: number;
  sort_order: number; archived_at: string | null; created_at: string; scrap_count: number;
}

function pocketFromRow(row: PocketRow): Pocket {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    hue: row.hue,
    sortOrder: row.sort_order,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    scrapCount: row.scrap_count,
  };
}

interface ScrapRow {
  id: string; pocket_id: string | null; kind: ScrapKind; title: string | null; body: string;
  raw_body: string | null;
  note: string | null; source_url: string | null; file_path: string | null; mime: string | null;
  enrich_status: Scrap['enrichStatus']; created_at: string; updated_at: string;
  last_seen_at: string; seen_count: number; deleted_at: string | null;
  suggested_merge_scrap_id: string | null;
  processed_at: string | null; processed_by: string | null;
}

interface EnrichmentRow {
  scrap_id: string; summary: string | null; tags: string; entities: string;
  suggested_pocket_id: string | null; model: string; created_at: string;
}

interface ListItemRow {
  id: string; scrap_id: string; position: number; name: string; detail: string | null;
  tags: string; item_date: string | null; created_at: string;
}

function enrichmentFromRow(row: EnrichmentRow): Enrichment {
  return {
    scrapId: row.scrap_id,
    summary: row.summary,
    tags: JSON.parse(row.tags),
    entities: JSON.parse(row.entities),
    suggestedPocketId: row.suggested_pocket_id,
    model: row.model,
    createdAt: row.created_at,
  };
}

function listItemFromRow(row: ListItemRow): ListItem {
  return {
    id: row.id,
    scrapId: row.scrap_id,
    position: row.position,
    name: row.name,
    detail: row.detail,
    tags: JSON.parse(row.tags),
    date: row.item_date,
    createdAt: row.created_at,
  };
}

function scrapFromRow(
  row: ScrapRow, enrichment: EnrichmentRow | null, items: ListItemRow[], mergeTargetTitle: string | null,
): Scrap {
  return {
    id: row.id,
    pocketId: row.pocket_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    rawBody: row.raw_body,
    note: row.note,
    sourceUrl: row.source_url,
    filePath: row.file_path,
    mime: row.mime,
    enrichStatus: row.enrich_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
    seenCount: row.seen_count,
    deletedAt: row.deleted_at,
    enrichment: enrichment ? enrichmentFromRow(enrichment) : null,
    items: items.map(listItemFromRow),
    suggestedMergeScrapId: row.suggested_merge_scrap_id,
    suggestedMergeTitle: mergeTargetTitle,
    processedAt: row.processed_at,
    processedBy: row.processed_by,
  };
}

/** Loads enrichment, list items and the live merge-target title alongside a batch of scrap rows — every reader goes through this rather than joining ad hoc. */
function hydrateScraps(scraps: ScrapRow[]): Scrap[] {
  if (scraps.length === 0) return [];
  const ids = scraps.map((s) => s.id);
  const placeholders = ids.map(() => '?').join(',');
  const enrichmentRows = plainAll<EnrichmentRow>(
    getDb().prepare(`SELECT * FROM enrichment WHERE scrap_id IN (${placeholders})`).all(...ids),
  );
  const itemRows = plainAll<ListItemRow>(
    getDb().prepare(`SELECT * FROM list_items WHERE scrap_id IN (${placeholders}) ORDER BY position`).all(...ids),
  );
  const enrichmentById = new Map(enrichmentRows.map((r) => [r.scrap_id, r]));
  const itemsByScrapId = new Map<string, ListItemRow[]>();
  for (const row of itemRows) {
    const list = itemsByScrapId.get(row.scrap_id) ?? [];
    list.push(row);
    itemsByScrapId.set(row.scrap_id, list);
  }

  // Resolved fresh every fetch, not stored, so a merge suggestion never shows
  // a stale or deleted target's name.
  const mergeTargetIds = [...new Set(scraps.map((s) => s.suggested_merge_scrap_id).filter((id): id is string => !!id))];
  const mergeTitleById = new Map<string, string | null>();
  if (mergeTargetIds.length > 0) {
    const mp = mergeTargetIds.map(() => '?').join(',');
    const targetRows = plainAll<{ id: string; title: string | null }>(
      getDb().prepare(`SELECT id, title FROM scraps WHERE id IN (${mp}) AND deleted_at IS NULL`).all(...mergeTargetIds),
    );
    for (const t of targetRows) mergeTitleById.set(t.id, t.title);
  }

  return scraps.map((s) => scrapFromRow(
    s, enrichmentById.get(s.id) ?? null, itemsByScrapId.get(s.id) ?? [],
    s.suggested_merge_scrap_id ? (mergeTitleById.get(s.suggested_merge_scrap_id) ?? null) : null,
  ));
}

/* ------------------------------------------------------------------ *
 * Pockets
 * ------------------------------------------------------------------ */

const POCKET_SELECT = `
  SELECT p.*, (
    SELECT COUNT(*) FROM scraps s WHERE s.pocket_id = p.id AND s.deleted_at IS NULL
  ) as scrap_count
  FROM pockets p
`;

export function listPockets(includeArchived = false): Pocket[] {
  const where = includeArchived ? '' : 'WHERE p.archived_at IS NULL';
  const rows = plainAll<PocketRow>(
    getDb().prepare(`${POCKET_SELECT} ${where} ORDER BY p.sort_order, p.created_at`).all(),
  );
  return rows.map(pocketFromRow);
}

export function getPocket(id: string): Pocket | null {
  const row = getDb().prepare(`${POCKET_SELECT} WHERE p.id = ?`).get(id) as PocketRow | undefined;
  return row ? pocketFromRow(row) : null;
}

export function createPocket(input: { name: string; description?: string | null; hue?: number }): Pocket {
  const id = newId();
  const nowIso = now();
  const maxOrder = getDb().prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM pockets').get() as { m: number };
  getDb()
    .prepare(
      'INSERT INTO pockets (id, name, description, hue, sort_order, archived_at, created_at) VALUES (?,?,?,?,?,NULL,?)',
    )
    .run(id, input.name, input.description ?? null, input.hue ?? Math.floor(Math.random() * 360), maxOrder.m + 1, nowIso);
  return getPocket(id)!;
}

export function updatePocket(
  id: string,
  patch: { name?: string; description?: string | null; hue?: number; sortOrder?: number },
): Pocket | null {
  const existing = getPocket(id);
  if (!existing) return null;
  getDb()
    .prepare(
      'UPDATE pockets SET name = ?, description = ?, hue = ?, sort_order = ? WHERE id = ?',
    )
    .run(
      patch.name ?? existing.name,
      patch.description !== undefined ? patch.description : existing.description,
      patch.hue ?? existing.hue,
      patch.sortOrder ?? existing.sortOrder,
      id,
    );
  return getPocket(id);
}

export function archivePocket(id: string): void {
  getDb().prepare('UPDATE pockets SET archived_at = ? WHERE id = ?').run(now(), id);
}

/* ------------------------------------------------------------------ *
 * Scraps — capture, read, update, soft delete
 * ------------------------------------------------------------------ */

export interface CaptureInput {
  pocketId: string | null;
  kind: ScrapKind;
  title?: string | null;
  body: string;
  /** The untouched original, when body has been replaced by a live "extract key info" pass. */
  rawBody?: string | null;
  note?: string | null;
  sourceUrl?: string | null;
  filePath?: string | null;
  mime?: string | null;
  /** Set by extraction when this looks like a continuation of an existing running list. */
  suggestedMergeScrapId?: string | null;
}

export function createScrap(input: CaptureInput): Scrap {
  const id = newId();
  const nowIso = now();
  getDb()
    .prepare(
      `INSERT INTO scraps
        (id, pocket_id, kind, title, body, raw_body, note, source_url, file_path, mime,
         enrich_status, created_at, updated_at, last_seen_at, seen_count, deleted_at, suggested_merge_scrap_id)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?, ?, 0, NULL, ?)`,
    )
    .run(
      id, input.pocketId, input.kind, input.title ?? null, input.body, input.rawBody ?? null, input.note ?? null,
      input.sourceUrl ?? null, input.filePath ?? null, input.mime ?? null, nowIso, nowIso, nowIso,
      input.suggestedMergeScrapId ?? null,
    );
  return getScrap(id)!;
}

export function getScrap(id: string): Scrap | null {
  const row = getDb().prepare('SELECT * FROM scraps WHERE id = ?').get(id) as ScrapRow | undefined;
  if (!row) return null;
  return hydrateScraps([row])[0] ?? null;
}

export function getScraps(ids: string[]): Scrap[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = plainAll<ScrapRow>(
    getDb().prepare(`SELECT * FROM scraps WHERE id IN (${placeholders}) AND deleted_at IS NULL`).all(...ids),
  );
  // Preserve the caller's ordering — callers (e.g. a lens) rely on it.
  const byId = new Map(hydrateScraps(rows).map((s) => [s.id, s]));
  return ids.map((id) => byId.get(id)).filter((s): s is Scrap => s !== undefined);
}

export interface ListScrapsOptions {
  pocketId?: string | null; // null = "All pockets" (no filter), undefined not allowed here
  q?: string;
  kind?: ScrapKind;
  order?: 'newest' | 'oldest';
  limit?: number;
  offset?: number;
}

export function listScraps(opts: ListScrapsOptions): { scraps: Scrap[]; total: number } {
  const clauses: string[] = ['deleted_at IS NULL'];
  const params: (string | number | null)[] = [];

  if (opts.pocketId) {
    clauses.push('pocket_id = ?');
    params.push(opts.pocketId);
  }
  if (opts.kind) {
    clauses.push('kind = ?');
    params.push(opts.kind);
  }

  let fromFts = false;
  if (opts.q && opts.q.trim()) {
    fromFts = true;
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const order = opts.order === 'oldest' ? 'ASC' : 'DESC';
  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;

  if (fromFts) {
    const ftsQuery = ftsEscape(opts.q!.trim());
    // Matches a scrap directly (title/body/note/tags) OR through one of its
    // list items (name/detail/tags) — a keyword search for "Harbour Line" has to find
    // the night-trains note even though "Harbour Line" only appears inside one item row,
    // not in the note's own title or context blurb.
    const matchClause = `(
      s.rowid IN (SELECT rowid FROM scraps_fts WHERE scraps_fts MATCH ?)
      OR s.id IN (SELECT scrap_id FROM list_items WHERE rowid IN (SELECT rowid FROM list_items_fts WHERE list_items_fts MATCH ?))
    )`;
    const rows = plainAll<ScrapRow>(
      getDb()
        .prepare(
          `SELECT s.* FROM scraps s
           WHERE ${matchClause} AND ${clauses.join(' AND ')}
           ORDER BY s.created_at ${order}
           LIMIT ? OFFSET ?`,
        )
        .all(ftsQuery, ftsQuery, ...params, limit, offset),
    );
    const totalRow = getDb()
      .prepare(
        `SELECT COUNT(*) as n FROM scraps s
         WHERE ${matchClause} AND ${clauses.join(' AND ')}`,
      )
      .get(ftsQuery, ftsQuery, ...params) as { n: number };
    return { scraps: hydrateScraps(rows), total: totalRow.n };
  }

  const rows = plainAll<ScrapRow>(
    getDb()
      .prepare(`SELECT * FROM scraps ${where} ORDER BY created_at ${order} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset),
  );
  const totalRow = getDb().prepare(`SELECT COUNT(*) as n FROM scraps ${where}`).get(...params) as { n: number };
  return { scraps: hydrateScraps(rows), total: totalRow.n };
}

/** FTS5 special characters break MATCH syntax; quote each token as a phrase. */
function ftsEscape(query: string): string {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(' ');
}

export function updateScrap(
  id: string,
  patch: { pocketId?: string | null; title?: string | null; body?: string; note?: string | null },
): Scrap | null {
  const existing = getScrap(id);
  if (!existing) return null;
  getDb()
    .prepare('UPDATE scraps SET pocket_id = ?, title = ?, body = ?, note = ?, updated_at = ? WHERE id = ?')
    .run(
      patch.pocketId !== undefined ? patch.pocketId : existing.pocketId,
      patch.title !== undefined ? patch.title : existing.title,
      patch.body !== undefined ? patch.body : existing.body,
      patch.note !== undefined ? patch.note : existing.note,
      now(),
      id,
    );
  // A body edit invalidates any embedding/tags computed for the old text.
  if (patch.body !== undefined && patch.body !== existing.body) {
    getDb().prepare("UPDATE scraps SET enrich_status = 'pending' WHERE id = ?").run(id);
    getDb().prepare('DELETE FROM embeddings WHERE scrap_id = ?').run(id);
  }
  return getScrap(id);
}

export function softDeleteScrap(id: string): void {
  getDb().prepare('UPDATE scraps SET deleted_at = ? WHERE id = ?').run(now(), id);
}

/** Marks a scrap as handled elsewhere (e.g. adopted as a note by another app) — idempotent, so a repeat call from a retry just refreshes the timestamp rather than erroring. */
export function markScrapProcessed(id: string, by: string): Scrap | null {
  if (!getScrap(id)) return null;
  getDb().prepare('UPDATE scraps SET processed_at = ?, processed_by = ? WHERE id = ?').run(now(), by, id);
  return getScrap(id);
}

/** For merging a duplicate note away entirely — the source scrap never had independent value once its items land on the target. */
export function hardDeleteScrap(id: string): void {
  getDb().prepare('DELETE FROM scraps WHERE id = ?').run(id);
}

/** Marks scraps as looked-at just now — called whenever a lens or the map opens them. */
export function touchScraps(ids: string[]): void {
  if (ids.length === 0) return;
  const nowIso = now();
  const stmt = getDb().prepare('UPDATE scraps SET last_seen_at = ?, seen_count = seen_count + 1 WHERE id = ?');
  for (const id of ids) stmt.run(nowIso, id);
}

/** The oldest-looked-at scraps — powers "ideas I haven't looked at in a while". */
export function forgottenScraps(opts: { pocketId?: string | null; limit?: number } = {}): Scrap[] {
  const clauses = ['deleted_at IS NULL'];
  const params: (string | number | null)[] = [];
  if (opts.pocketId) {
    clauses.push('pocket_id = ?');
    params.push(opts.pocketId);
  }
  const rows = plainAll<ScrapRow>(
    getDb()
      .prepare(
        `SELECT * FROM scraps WHERE ${clauses.join(' AND ')} ORDER BY last_seen_at ASC LIMIT ?`,
      )
      .all(...params, opts.limit ?? 20),
  );
  return hydrateScraps(rows);
}

export interface FilterOptions {
  pocketId?: string | null;
  from?: string; // YYYY-MM-DD
  to?: string;
  kind?: ScrapKind;
  tags?: string[];
  entities?: string[];
  limit?: number;
}

export function filterScraps(opts: FilterOptions): Scrap[] {
  const clauses = ['s.deleted_at IS NULL'];
  const params: (string | number | null)[] = [];
  if (opts.pocketId) {
    clauses.push('s.pocket_id = ?');
    params.push(opts.pocketId);
  }
  if (opts.from) {
    clauses.push('s.created_at >= ?');
    params.push(opts.from);
  }
  if (opts.to) {
    clauses.push('s.created_at <= ?');
    params.push(`${opts.to}T23:59:59.999Z`);
  }
  if (opts.kind) {
    clauses.push('s.kind = ?');
    params.push(opts.kind);
  }

  let join = '';
  if ((opts.tags && opts.tags.length > 0) || (opts.entities && opts.entities.length > 0)) {
    join = 'JOIN enrichment e ON e.scrap_id = s.id';
    for (const tag of opts.tags ?? []) {
      clauses.push('EXISTS (SELECT 1 FROM json_each(e.tags) WHERE lower(value) = lower(?))');
      params.push(tag);
    }
    for (const entity of opts.entities ?? []) {
      clauses.push('EXISTS (SELECT 1 FROM json_each(e.entities) WHERE lower(value) = lower(?))');
      params.push(entity);
    }
  }

  const rows = plainAll<ScrapRow>(
    getDb()
      .prepare(
        `SELECT s.* FROM scraps s ${join} WHERE ${clauses.join(' AND ')}
         ORDER BY s.created_at DESC LIMIT ?`,
      )
      .all(...params, opts.limit ?? 100),
  );
  return hydrateScraps(rows);
}

export function listTags(pocketId?: string | null): { tag: string; count: number }[] {
  const clauses = ['s.deleted_at IS NULL'];
  const params: (string | number | null)[] = [];
  if (pocketId) {
    clauses.push('s.pocket_id = ?');
    params.push(pocketId);
  }
  const rows = plainAll<{ tag: string; count: number }>(
    getDb()
      .prepare(
        `SELECT value as tag, COUNT(*) as count
         FROM enrichment e JOIN scraps s ON s.id = e.scrap_id, json_each(e.tags)
         WHERE ${clauses.join(' AND ')}
         GROUP BY lower(value) ORDER BY count DESC LIMIT 200`,
      )
      .all(...params),
  );
  return rows;
}

export function listEntities(pocketId?: string | null): { entity: string; count: number }[] {
  const clauses = ['s.deleted_at IS NULL'];
  const params: (string | number | null)[] = [];
  if (pocketId) {
    clauses.push('s.pocket_id = ?');
    params.push(pocketId);
  }
  const rows = plainAll<{ entity: string; count: number }>(
    getDb()
      .prepare(
        `SELECT value as entity, COUNT(*) as count
         FROM enrichment e JOIN scraps s ON s.id = e.scrap_id, json_each(e.entities)
         WHERE ${clauses.join(' AND ')}
         GROUP BY lower(value) ORDER BY count DESC LIMIT 200`,
      )
      .all(...params),
  );
  return rows;
}

/* ------------------------------------------------------------------ *
 * Enrichment + embeddings
 * ------------------------------------------------------------------ */

export function pendingEnrichment(limit = 10): Scrap[] {
  const rows = plainAll<ScrapRow>(
    getDb()
      .prepare("SELECT * FROM scraps WHERE enrich_status = 'pending' AND deleted_at IS NULL ORDER BY created_at ASC LIMIT ?")
      .all(limit),
  );
  return hydrateScraps(rows);
}

export function saveEnrichment(
  scrapId: string,
  data: { summary: string | null; tags: string[]; entities: string[]; suggestedPocketId: string | null; model: string },
): void {
  const nowIso = now();
  getDb()
    .prepare(
      `INSERT INTO enrichment (scrap_id, summary, tags, entities, suggested_pocket_id, model, created_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(scrap_id) DO UPDATE SET
         summary = excluded.summary, tags = excluded.tags, entities = excluded.entities,
         suggested_pocket_id = excluded.suggested_pocket_id, model = excluded.model, created_at = excluded.created_at`,
    )
    .run(scrapId, data.summary, JSON.stringify(data.tags), JSON.stringify(data.entities), data.suggestedPocketId, data.model, nowIso);
  getDb().prepare("UPDATE scraps SET enrich_status = 'done' WHERE id = ?").run(scrapId);
}

export function markEnrichmentFailed(scrapId: string): void {
  getDb().prepare("UPDATE scraps SET enrich_status = 'failed' WHERE id = ?").run(scrapId);
}

/* ------------------------------------------------------------------ *
 * List items — the searchable rows inside an extracted note. One paste
 * about thirteen trains is one scrap (one organizing title), but each
 * train is still its own row here, so "good coastal routes with sleeper
 * cabins" can find the Harbour Line row without caring which note it lives in.
 * ------------------------------------------------------------------ */

/** Replaces every item a scrap has. Extraction always writes a scrap's full item list in one pass, never a single row. */
export function replaceListItems(
  scrapId: string,
  items: { name: string; detail: string | null; tags: string[]; date: string | null }[],
): void {
  const db = getDb();
  db.prepare('DELETE FROM list_items WHERE scrap_id = ?').run(scrapId);
  const insert = db.prepare(
    `INSERT INTO list_items (id, scrap_id, position, name, detail, tags, item_date, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  );
  const nowIso = now();
  items.forEach((item, position) => {
    insert.run(newId(), scrapId, position, item.name, item.detail, JSON.stringify(item.tags), item.date, nowIso);
  });
}

export interface ExistingList {
  id: string;
  title: string | null;
  itemCount: number;
  sampleTags: string[];
}

/**
 * Candidate "running lists" — scraps that already have items — for
 * extraction to check a new paste against before deciding whether to start
 * a fresh note. Scoped to a pocket when given one, since that's the natural
 * boundary a person organizes running lists within.
 */
export function findExistingLists(pocketId: string | null): ExistingList[] {
  const clauses = ['s.deleted_at IS NULL'];
  const params: string[] = [];
  if (pocketId) {
    clauses.push('s.pocket_id = ?');
    params.push(pocketId);
  }
  const rows = plainAll<{ id: string; title: string | null; item_count: number }>(
    getDb()
      .prepare(
        `SELECT s.id, s.title, COUNT(li.id) as item_count
         FROM scraps s JOIN list_items li ON li.scrap_id = s.id
         WHERE ${clauses.join(' AND ')}
         GROUP BY s.id
         ORDER BY item_count DESC`,
      )
      .all(...params),
  );
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const tagRows = plainAll<{ scrap_id: string; tags: string }>(
    getDb().prepare(`SELECT scrap_id, tags FROM list_items WHERE scrap_id IN (${placeholders})`).all(...ids),
  );
  const tagsByScrap = new Map<string, Set<string>>();
  for (const row of tagRows) {
    const set = tagsByScrap.get(row.scrap_id) ?? new Set<string>();
    for (const tag of JSON.parse(row.tags) as string[]) set.add(tag);
    tagsByScrap.set(row.scrap_id, set);
  }

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    itemCount: r.item_count,
    sampleTags: [...(tagsByScrap.get(r.id) ?? [])].slice(0, 8),
  }));
}

/**
 * Folds a freshly-extracted scrap into an existing running list: its items
 * are appended, continuing the target's own numbering, its note text is
 * appended too if it said something the target didn't already, and the
 * source scrap — which never had independent value once its items land on
 * the target — is hard-deleted rather than left as a soft-deleted orphan.
 */
/** The one place list_items actually gets INSERTed outside of replaceListItems' full rewrite — continues a scrap's own position numbering. */
function insertListItemsContinuing(
  scrapId: string,
  items: { name: string; detail: string | null; tags: string[]; date: string | null }[],
): void {
  if (items.length === 0) return;
  const db = getDb();
  const maxPos = (db.prepare('SELECT COALESCE(MAX(position), -1) as m FROM list_items WHERE scrap_id = ?').get(scrapId) as { m: number }).m;
  const insert = db.prepare(
    `INSERT INTO list_items (id, scrap_id, position, name, detail, tags, item_date, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  );
  const nowIso = now();
  items.forEach((item, i) => {
    insert.run(newId(), scrapId, maxPos + 1 + i, item.name, item.detail, JSON.stringify(item.tags), item.date, nowIso);
  });
}

/**
 * Appends a single new row to an existing list — the "just paste a name, it
 * goes on the list" path (see the short-paste list-match suggestion). No
 * source scrap ever exists for this one; unlike `mergeScrapItems`, there's
 * nothing to fold in or delete.
 */
export function appendListItem(
  scrapId: string,
  item: { name: string; detail: string | null; tags: string[]; date: string | null },
): Scrap | null {
  if (!getScrap(scrapId)) return null;
  insertListItemsContinuing(scrapId, [item]);
  getDb().prepare('UPDATE scraps SET updated_at = ? WHERE id = ?').run(now(), scrapId);
  return getScrap(scrapId);
}

export function mergeScrapItems(sourceId: string, targetId: string): Scrap | null {
  const source = getScrap(sourceId);
  const target = getScrap(targetId);
  if (!source || !target) return null;

  // A source with no items of its own (an extracted note that wasn't itself
  // list-shaped, say) still contributes one new row: its own title/body
  // become that row's name/detail, rather than the merge silently doing
  // nothing.
  const itemsToAdd = source.items.length > 0
    ? source.items.map((i) => ({ name: i.name, detail: i.detail, tags: i.tags, date: i.date }))
    : [{
      name: (source.title || source.body || 'Untitled').trim(),
      detail: source.title ? (source.body || null) : null,
      tags: [] as string[],
      date: null as string | null,
    }];
  insertListItemsContinuing(targetId, itemsToAdd);

  const nowIso = now();
  const mergedBody = source.body && !target.body.includes(source.body)
    ? [target.body, source.body].filter(Boolean).join('\n\n')
    : target.body;
  getDb().prepare('UPDATE scraps SET body = ?, updated_at = ? WHERE id = ?').run(mergedBody, nowIso, targetId);

  hardDeleteScrap(sourceId);
  return getScrap(targetId);
}

/** Keeps the new scrap as its own note — the suggestion just stops being shown. */
export function dismissMergeSuggestion(id: string): void {
  getDb().prepare('UPDATE scraps SET suggested_merge_scrap_id = NULL WHERE id = ?').run(id);
}

export interface ListItemMatch {
  itemId: string;
  scrapId: string;
  pocketId: string | null;
  scrapTitle: string | null;
  name: string;
  detail: string | null;
  tags: string[];
  date: string | null;
}

/**
 * Structured search over every list item across every note — "small museums
 * open on Mondays" becomes keywords checked against name/detail/
 * tags, rather than hoping full-text search on prose happens to contain the
 * right words. Keywords are ANDed: each one must match somewhere on the row.
 */
export function searchListItems(opts: {
  pocketId?: string | null;
  keywords?: string[];
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}): ListItemMatch[] {
  const clauses = ['s.deleted_at IS NULL'];
  const params: (string | number | null)[] = [];

  if (opts.pocketId) {
    clauses.push('s.pocket_id = ?');
    params.push(opts.pocketId);
  }
  for (const keyword of opts.keywords ?? []) {
    clauses.push('(lower(li.name) LIKE ? OR lower(li.detail) LIKE ? OR lower(li.tags) LIKE ?)');
    const needle = `%${keyword.toLowerCase()}%`;
    params.push(needle, needle, needle);
  }
  if (opts.dateFrom) {
    clauses.push('(li.item_date IS NULL OR li.item_date >= ?)');
    params.push(opts.dateFrom);
  }
  if (opts.dateTo) {
    clauses.push('(li.item_date IS NULL OR li.item_date <= ?)');
    params.push(opts.dateTo);
  }

  const rows = plainAll<{
    id: string; scrap_id: string; pocket_id: string | null; scrap_title: string | null;
    name: string; detail: string | null; tags: string; item_date: string | null;
  }>(
    getDb()
      .prepare(
        `SELECT li.id, li.scrap_id, s.pocket_id, s.title as scrap_title, li.name, li.detail, li.tags, li.item_date
         FROM list_items li JOIN scraps s ON s.id = li.scrap_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY (li.item_date IS NULL), li.item_date ASC, li.position ASC
         LIMIT ?`,
      )
      .all(...params, opts.limit ?? 100),
  );

  return rows.map((r) => ({
    itemId: r.id,
    scrapId: r.scrap_id,
    pocketId: r.pocket_id,
    scrapTitle: r.scrap_title,
    name: r.name,
    detail: r.detail,
    tags: JSON.parse(r.tags),
    date: r.item_date,
  }));
}

export function saveEmbedding(scrapId: string, vector: Float32Array, model: string): void {
  const buf = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
  getDb()
    .prepare(
      `INSERT INTO embeddings (scrap_id, vector, dims, model, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(scrap_id) DO UPDATE SET vector = excluded.vector, dims = excluded.dims, model = excluded.model, created_at = excluded.created_at`,
    )
    .run(scrapId, buf, vector.length, model, now());
}

export function getEmbedding(scrapId: string): Float32Array | null {
  const row = getDb().prepare('SELECT vector, dims FROM embeddings WHERE scrap_id = ?').get(scrapId) as
    | { vector: Uint8Array; dims: number }
    | undefined;
  if (!row) return null;
  return new Float32Array(row.vector.buffer, row.vector.byteOffset, row.dims);
}

export function allEmbeddings(): { scrapId: string; vector: Float32Array }[] {
  const rows = getDb().prepare('SELECT scrap_id, vector, dims FROM embeddings').all() as {
    scrap_id: string; vector: Uint8Array; dims: number;
  }[];
  return rows.map((r) => ({
    scrapId: r.scrap_id,
    vector: new Float32Array(r.vector.buffer, r.vector.byteOffset, r.dims),
  }));
}

/* ------------------------------------------------------------------ *
 * Lenses
 * ------------------------------------------------------------------ */

interface LensRow {
  id: string; pocket_id: string | null; prompt: string; title: string | null;
  kind: LensKind; result: string; created_at: string; refreshed_at: string;
}

function lensFromRow(row: LensRow): Lens {
  return {
    id: row.id,
    pocketId: row.pocket_id,
    prompt: row.prompt,
    title: row.title,
    kind: row.kind,
    groups: JSON.parse(row.result) as LensGroup[],
    createdAt: row.created_at,
    refreshedAt: row.refreshed_at,
  };
}

export function saveLens(input: {
  pocketId: string | null; prompt: string; title: string | null; kind: LensKind; groups: LensGroup[];
}): Lens {
  const id = newId();
  const nowIso = now();
  getDb()
    .prepare(
      'INSERT INTO lenses (id, pocket_id, prompt, title, kind, result, created_at, refreshed_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(id, input.pocketId, input.prompt, input.title, input.kind, JSON.stringify(input.groups), nowIso, nowIso);
  return getLens(id)!;
}

export function getLens(id: string): Lens | null {
  const row = getDb().prepare('SELECT * FROM lenses WHERE id = ?').get(id) as LensRow | undefined;
  return row ? lensFromRow(row) : null;
}

export function listLenses(pocketId: string | null, kind?: LensKind): Lens[] {
  const clauses: string[] = [];
  const params: (string | number | null)[] = [];
  if (pocketId !== undefined) {
    clauses.push(pocketId === null ? 'pocket_id IS NULL' : 'pocket_id = ?');
    if (pocketId !== null) params.push(pocketId);
  }
  if (kind) {
    clauses.push('kind = ?');
    params.push(kind);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = plainAll<LensRow>(
    getDb().prepare(`SELECT * FROM lenses ${where} ORDER BY created_at DESC`).all(...params),
  );
  return rows.map(lensFromRow);
}

export function deleteLens(id: string): void {
  getDb().prepare('DELETE FROM lenses WHERE id = ?').run(id);
}

/* ------------------------------------------------------------------ *
 * Map: layout, edges, constellations
 * ------------------------------------------------------------------ */

export function saveMapLayout(points: { scrapId: string; x: number; y: number; z: number; clusterId: string | null }[]): void {
  const nowIso = now();
  const stmt = getDb().prepare(
    `INSERT INTO map_layout (scrap_id, x, y, z, cluster_id, computed_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(scrap_id) DO UPDATE SET x=excluded.x, y=excluded.y, z=excluded.z, cluster_id=excluded.cluster_id, computed_at=excluded.computed_at`,
  );
  for (const p of points) stmt.run(p.scrapId, p.x, p.y, p.z, p.clusterId, nowIso);
}

export function saveMapEdges(edges: MapEdge[]): void {
  getDb().exec('DELETE FROM map_edges');
  const stmt = getDb().prepare('INSERT OR IGNORE INTO map_edges (a, b, weight) VALUES (?,?,?)');
  for (const e of edges) stmt.run(e.a, e.b, e.weight);
}

export function saveConstellations(constellations: { name: string; blurb: string | null; starIds: string[]; centroid: [number, number, number] }[]): void {
  getDb().exec('DELETE FROM constellations');
  const stmt = getDb().prepare(
    'INSERT INTO constellations (id, name, blurb, star_ids, centroid, computed_at) VALUES (?,?,?,?,?,?)',
  );
  const nowIso = now();
  for (const c of constellations) {
    stmt.run(newId(), c.name, c.blurb, JSON.stringify(c.starIds), JSON.stringify(c.centroid), nowIso);
  }
}

export function getMapData(pocketId?: string | null): MapData {
  const layoutRows = getDb().prepare('SELECT * FROM map_layout').all() as {
    scrap_id: string; x: number; y: number; z: number; cluster_id: string | null; computed_at: string;
  }[];
  if (layoutRows.length === 0) {
    return { stars: [], edges: [], constellations: [], computedAt: null, stale: true };
  }

  const scrapIds = layoutRows.map((r) => r.scrap_id);
  const scraps = new Map(getScraps(scrapIds).map((s) => [s.id, s]));

  let stars: MapStar[] = layoutRows
    .filter((r) => scraps.has(r.scrap_id))
    .map((r) => {
      const scrap = scraps.get(r.scrap_id)!;
      return {
        scrapId: r.scrap_id,
        pocketId: scrap.pocketId,
        x: r.x, y: r.y, z: r.z,
        clusterId: r.cluster_id,
        title: scrap.title,
        summary: scrap.enrichment?.summary ?? null,
        kind: scrap.kind,
        createdAt: scrap.createdAt,
        lastSeenAt: scrap.lastSeenAt,
      };
    });

  if (pocketId) stars = stars.filter((s) => s.pocketId === pocketId);
  const starIdSet = new Set(stars.map((s) => s.scrapId));

  const edgeRows = plainAll<MapEdge>(getDb().prepare('SELECT a, b, weight FROM map_edges').all());
  const edges = edgeRows.filter((e) => starIdSet.has(e.a) && starIdSet.has(e.b));

  const constellationRows = getDb().prepare('SELECT * FROM constellations').all() as {
    id: string; name: string; blurb: string | null; star_ids: string; computed_at: string;
  }[];
  const constellations: Constellation[] = constellationRows
    .map((r) => ({
      id: r.id,
      name: r.name,
      blurb: r.blurb,
      starIds: (JSON.parse(r.star_ids) as string[]).filter((id) => starIdSet.has(id)),
      computedAt: r.computed_at,
    }))
    .filter((c) => c.starIds.length > 0);

  // Newer scraps than the last full recompute mean the map is stale; the UI
  // can offer a "recompute" nudge instead of pretending everything is placed.
  const computedAt = layoutRows[0]?.computed_at ?? null;
  const newerCount = computedAt
    ? (getDb().prepare('SELECT COUNT(*) as n FROM scraps WHERE created_at > ? AND deleted_at IS NULL').get(computedAt) as { n: number }).n
    : 0;

  return { stars, edges, constellations, computedAt, stale: newerCount > 0 };
}

export function scrapsMissingLayout(): Scrap[] {
  const rows = plainAll<ScrapRow>(
    getDb()
      .prepare(
        `SELECT s.* FROM scraps s
         LEFT JOIN map_layout m ON m.scrap_id = s.id
         WHERE m.scrap_id IS NULL AND s.deleted_at IS NULL`,
      )
      .all(),
  );
  return hydrateScraps(rows);
}

/* ------------------------------------------------------------------ *
 * Runs — which credential each AI call spent
 * ------------------------------------------------------------------ */

export function recordRun(
  purpose: RunPurpose,
  credential: RunCredential,
  apiKeySource: string | null,
  resultSubtype: string | null,
  costUsd: number | null,
): void {
  getDb()
    .prepare(
      `INSERT INTO runs (id, purpose, credential, api_key_source, result_subtype, cost_usd, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    )
    .run(newId(), purpose, credential, apiKeySource, resultSubtype, costUsd, now());
}

export function getRunSummary(limit = 200): RunSummary {
  const rows = getDb()
    .prepare('SELECT credential, result_subtype FROM runs ORDER BY created_at DESC LIMIT ?')
    .all(limit) as { credential: RunCredential; result_subtype: string | null }[];
  return {
    total: rows.length,
    onSubscription: rows.filter((r) => r.credential === 'subscription').length,
    onApiKey: rows.filter((r) => r.credential === 'api').length,
    failed: rows.filter((r) => r.result_subtype && r.result_subtype.startsWith('error')).length,
  };
}

/** Sets a scrap's body without touching enrich_status or invalidating its embedding — used by ingestion (link excerpts, file text) and enrichment (image descriptions) rather than the user-facing updateScrap. */
export function setScrapBody(id: string, body: string, title?: string | null): void {
  const existing = getScrap(id);
  if (!existing) return;
  getDb()
    .prepare('UPDATE scraps SET body = ?, title = ?, updated_at = ? WHERE id = ?')
    .run(body, title !== undefined ? title : existing.title, now(), id);
}

export function countScraps(): number {
  const row = getDb().prepare('SELECT COUNT(*) as n FROM scraps WHERE deleted_at IS NULL').get() as { n: number };
  return row.n;
}
