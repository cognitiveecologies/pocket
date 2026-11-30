import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The only file that touches SQLite directly.
 *
 * Uses Node's built-in `node:sqlite` rather than a native npm package: no
 * compilation step, nothing that breaks on a fresh install or a Node
 * upgrade. Everything below is plain SQL, so swapping the driver would mean
 * rewriting this file and nothing else.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
export const DATA_DIR = resolve(ROOT, 'data');
export const UPLOADS_DIR = resolve(DATA_DIR, 'uploads');

let db: DatabaseSync;

export function getDb(): DatabaseSync {
  if (!db) throw new Error('Database not open. Call openDb() first.');
  return db;
}

export function openDb(file?: string): DatabaseSync {
  // POCKET_DB exists so a throwaway database can be pointed at for a smoke
  // test without touching the real one.
  const path = file ?? process.env.POCKET_DB ?? resolve(DATA_DIR, 'pocket.db');
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
    mkdirSync(UPLOADS_DIR, { recursive: true });
  }

  db = new DatabaseSync(path);
  // WAL keeps reads fast and survives an ungraceful shutdown; FULL sync means
  // a saved scrap is on disk before the request returns.
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA foreign_keys = ON');

  migrate(db);
  seedPockets(db);
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = undefined as unknown as DatabaseSync;
  }
}

/** Ordered, append-only. Never edit a migration that has shipped — add a new one. */
const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: '001_initial',
    sql: `
      CREATE TABLE pockets (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        description TEXT,
        hue         INTEGER NOT NULL DEFAULT 220,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        created_at  TEXT NOT NULL
      );

      CREATE TABLE scraps (
        id             TEXT PRIMARY KEY,
        pocket_id      TEXT REFERENCES pockets(id) ON DELETE SET NULL,
        kind           TEXT NOT NULL CHECK (kind IN ('text','link','image','file')),
        title          TEXT,
        body           TEXT NOT NULL DEFAULT '',
        note           TEXT,
        source_url     TEXT,
        file_path      TEXT,
        mime           TEXT,
        enrich_status  TEXT NOT NULL DEFAULT 'pending'
                         CHECK (enrich_status IN ('pending','done','failed','skipped')),
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        last_seen_at   TEXT NOT NULL,
        seen_count     INTEGER NOT NULL DEFAULT 0,
        deleted_at     TEXT
      );
      CREATE INDEX idx_scraps_pocket ON scraps(pocket_id);
      CREATE INDEX idx_scraps_created ON scraps(created_at);
      CREATE INDEX idx_scraps_last_seen ON scraps(last_seen_at);
      CREATE INDEX idx_scraps_enrich_status ON scraps(enrich_status);

      -- Instant keyword search. Kept in sync by triggers below rather than by
      -- application code, so nothing can write a scrap and forget to index it.
      CREATE VIRTUAL TABLE scraps_fts USING fts5(
        title, body, note, tags,
        content='scraps', content_rowid='rowid'
      );

      CREATE TRIGGER scraps_ai AFTER INSERT ON scraps BEGIN
        INSERT INTO scraps_fts(rowid, title, body, note, tags)
        VALUES (new.rowid, new.title, new.body, new.note, '');
      END;
      CREATE TRIGGER scraps_ad AFTER DELETE ON scraps BEGIN
        INSERT INTO scraps_fts(scraps_fts, rowid, title, body, note, tags)
        VALUES ('delete', old.rowid, old.title, old.body, old.note, '');
      END;
      CREATE TRIGGER scraps_au AFTER UPDATE ON scraps BEGIN
        INSERT INTO scraps_fts(scraps_fts, rowid, title, body, note, tags)
        VALUES ('delete', old.rowid, old.title, old.body, old.note, '');
        INSERT INTO scraps_fts(rowid, title, body, note, tags)
        VALUES (new.rowid, new.title, new.body, new.note,
          (SELECT COALESCE(json_group_array(value), '') FROM json_each(
            (SELECT tags FROM enrichment WHERE scrap_id = new.id)
          )));
      END;

      CREATE TABLE enrichment (
        scrap_id            TEXT PRIMARY KEY REFERENCES scraps(id) ON DELETE CASCADE,
        summary             TEXT,
        tags                TEXT NOT NULL DEFAULT '[]',
        entities            TEXT NOT NULL DEFAULT '[]',
        suggested_pocket_id TEXT,
        model               TEXT NOT NULL,
        created_at          TEXT NOT NULL
      );

      -- Refreshes the FTS row's tags column once enrichment lands, since the
      -- scrap row itself never changes when tagging finishes.
      CREATE TRIGGER enrichment_ai AFTER INSERT ON enrichment BEGIN
        INSERT INTO scraps_fts(scraps_fts, rowid, title, body, note, tags)
        SELECT 'delete', rowid, title, body, note, '' FROM scraps WHERE id = new.scrap_id;
        INSERT INTO scraps_fts(rowid, title, body, note, tags)
        SELECT rowid, title, body, note,
          (SELECT COALESCE(json_group_array(value), '') FROM json_each(new.tags))
        FROM scraps WHERE id = new.scrap_id;
      END;

      CREATE TABLE embeddings (
        scrap_id   TEXT PRIMARY KEY REFERENCES scraps(id) ON DELETE CASCADE,
        vector     BLOB NOT NULL,
        dims       INTEGER NOT NULL,
        model      TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE lenses (
        id           TEXT PRIMARY KEY,
        pocket_id    TEXT REFERENCES pockets(id) ON DELETE CASCADE,
        prompt       TEXT NOT NULL,
        title        TEXT,
        kind         TEXT NOT NULL CHECK (kind IN ('suggested','saved','adhoc')),
        result       TEXT NOT NULL DEFAULT '[]',
        created_at   TEXT NOT NULL,
        refreshed_at TEXT NOT NULL
      );
      CREATE INDEX idx_lenses_pocket ON lenses(pocket_id);

      CREATE TABLE map_layout (
        scrap_id    TEXT PRIMARY KEY REFERENCES scraps(id) ON DELETE CASCADE,
        x           REAL NOT NULL,
        y           REAL NOT NULL,
        z           REAL NOT NULL,
        cluster_id  TEXT,
        computed_at TEXT NOT NULL
      );

      CREATE TABLE constellations (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        blurb        TEXT,
        star_ids     TEXT NOT NULL DEFAULT '[]',
        centroid     TEXT,
        computed_at  TEXT NOT NULL
      );

      CREATE TABLE map_edges (
        a      TEXT NOT NULL REFERENCES scraps(id) ON DELETE CASCADE,
        b      TEXT NOT NULL REFERENCES scraps(id) ON DELETE CASCADE,
        weight REAL NOT NULL,
        PRIMARY KEY (a, b)
      );

      CREATE TABLE runs (
        id             TEXT PRIMARY KEY,
        purpose        TEXT NOT NULL CHECK (purpose IN ('enrich','sort','lens','constellation')),
        credential     TEXT NOT NULL CHECK (credential IN ('subscription','api')),
        api_key_source TEXT,
        result_subtype TEXT,
        cost_usd       REAL,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_runs_created ON runs(created_at);

      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    // Live "extract key info" capture: a large paste can be boiled down to
    // just what matters, and — for list-shaped pastes —
    // a museum or train gets its own structured record (title,
    // deadline, eligibility, subject) rather than living only as prose the
    // sort agent has to re-read every time.
    name: '002_extraction',
    sql: `
      ALTER TABLE scraps ADD COLUMN raw_body TEXT;

      CREATE TABLE extractions (
        scrap_id    TEXT PRIMARY KEY REFERENCES scraps(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('opportunity')),
        title       TEXT,
        deadline    TEXT,
        eligibility TEXT,
        subject     TEXT,
        model       TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_extractions_deadline ON extractions(deadline);
      CREATE INDEX idx_extractions_subject ON extractions(subject);

      -- SQLite can't ALTER a CHECK constraint in place, so 'runs' is
      -- recreated to accept the new 'extract' purpose.
      ALTER TABLE runs RENAME TO runs_old;
      DROP INDEX idx_runs_created;
      CREATE TABLE runs (
        id             TEXT PRIMARY KEY,
        purpose        TEXT NOT NULL CHECK (purpose IN ('enrich','sort','lens','constellation','extract')),
        credential     TEXT NOT NULL CHECK (credential IN ('subscription','api')),
        api_key_source TEXT,
        result_subtype TEXT,
        cost_usd       REAL,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_runs_created ON runs(created_at);
      INSERT INTO runs SELECT * FROM runs_old;
      DROP TABLE runs_old;
    `,
  },
  {
    // A paste that lists several comparable things (trains, museums,
    // whatever) should extract into ONE well-organized note with a clear
    // title — not one scrap per row, which is what 002's one-opportunity-
    // per-scrap "extractions" table produced and which threw away the
    // organizing structure ("Night trains that book up before Jan 1") that was
    // the whole point of pulling the list out in the first place. Each row
    // inside that single note is still its own searchable item, though, so
    // "good coastal routes with sleeper cabins" can still find one row
    // without caring which note it lives in.
    name: '003_list_items',
    sql: `
      CREATE TABLE list_items (
        id         TEXT PRIMARY KEY,
        scrap_id   TEXT NOT NULL REFERENCES scraps(id) ON DELETE CASCADE,
        position   INTEGER NOT NULL,
        name       TEXT NOT NULL,
        detail     TEXT,
        tags       TEXT NOT NULL DEFAULT '[]',
        item_date  TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_list_items_scrap ON list_items(scrap_id);
      CREATE INDEX idx_list_items_date ON list_items(item_date);

      CREATE VIRTUAL TABLE list_items_fts USING fts5(
        name, detail, tags,
        content='list_items', content_rowid='rowid'
      );

      CREATE TRIGGER list_items_ai AFTER INSERT ON list_items BEGIN
        INSERT INTO list_items_fts(rowid, name, detail, tags)
        VALUES (new.rowid, new.name, new.detail, new.tags);
      END;
      CREATE TRIGGER list_items_ad AFTER DELETE ON list_items BEGIN
        INSERT INTO list_items_fts(list_items_fts, rowid, name, detail, tags)
        VALUES ('delete', old.rowid, old.name, old.detail, old.tags);
      END;
      CREATE TRIGGER list_items_au AFTER UPDATE ON list_items BEGIN
        INSERT INTO list_items_fts(list_items_fts, rowid, name, detail, tags)
        VALUES ('delete', old.rowid, old.name, old.detail, old.tags);
        INSERT INTO list_items_fts(rowid, name, detail, tags)
        VALUES (new.rowid, new.name, new.detail, new.tags);
      END;

      -- Carry old opportunity rows forward as one-item lists rather than
      -- silently dropping them on the schema change.
      INSERT INTO list_items (id, scrap_id, position, name, detail, tags, item_date, created_at)
      SELECT lower(hex(randomblob(16))), scrap_id, 0, COALESCE(title, 'Untitled'),
             NULLIF(TRIM(COALESCE(eligibility, '') ||
               CASE WHEN eligibility IS NOT NULL AND deadline IS NOT NULL THEN ' — ' ELSE '' END ||
               COALESCE(deadline, '')), ''),
             CASE WHEN subject IS NOT NULL THEN json_array(subject) ELSE '[]' END,
             deadline, created_at
      FROM extractions;

      DROP TABLE extractions;
    `,
  },
  {
    // A "running list" a person keeps adding to (museums to visit,
    // say) shouldn't fork into a new note every time something gets pasted
    // about it — extraction can now recognize a paste continues an existing
    // list and flag it. Not auto-merged: surfaced as a suggestion on the new
    // scrap (mirroring the existing suggested-pocket chip), acted on with
    // POST /:id/merge. No FK: a target that gets deleted just leaves a
    // dangling id, which the client already has to tolerate for a
    // hallucinated lens reference, so the same "quietly ignore" handling
    // covers it here for free.
    name: '004_merge_suggestions',
    sql: `
      ALTER TABLE scraps ADD COLUMN suggested_merge_scrap_id TEXT;
    `,
  },
  {
    // Adds 'list_match' as a valid run purpose — the quick "does this short
    // paste belong on an existing list" check (server/ai/suggestList.ts) is
    // its own kind of call (Haiku, one-shot, no tools), distinct enough from
    // enrichment/extraction to be worth its own line in the Settings page's
    // subscription-vs-API breakdown. SQLite can't ALTER a CHECK constraint in
    // place, so 'runs' is recreated, same as migration 002.
    name: '005_list_match_purpose',
    sql: `
      ALTER TABLE runs RENAME TO runs_old;
      DROP INDEX idx_runs_created;
      CREATE TABLE runs (
        id             TEXT PRIMARY KEY,
        purpose        TEXT NOT NULL CHECK (purpose IN ('enrich','sort','lens','constellation','extract','list_match')),
        credential     TEXT NOT NULL CHECK (credential IN ('subscription','api')),
        api_key_source TEXT,
        result_subtype TEXT,
        cost_usd       REAL,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_runs_created ON runs(created_at);
      INSERT INTO runs SELECT * FROM runs_old;
      DROP TABLE runs_old;
    `,
  },
  {
    // Lets an external app that copied a scrap elsewhere (e.g. a notes app
    // adopting a Thesis-pocket scrap as a note) mark it handled here,
    // without deleting it — the scrap stays in its pocket, just visibly
    // spoken for. `processed_by` names the app, not a person, so a card can
    // say where it went.
    name: '006_scrap_processed',
    sql: `
      ALTER TABLE scraps ADD COLUMN processed_at TEXT;
      ALTER TABLE scraps ADD COLUMN processed_by TEXT;
    `,
  },
];

function migrate(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      name       TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const applied = new Set(
    database.prepare('SELECT name FROM migrations').all().map((r) => (r as { name: string }).name),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.name)) continue;
    database.exec('BEGIN');
    try {
      database.exec(migration.sql);
      database
        .prepare('INSERT INTO migrations (name, applied_at) VALUES (?, ?)')
        .run(migration.name, new Date().toISOString());
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw new Error(`Migration ${migration.name} failed: ${(err as Error).message}`);
    }
  }
}

/** Three starter pockets, only inserted once and never re-added if deleted. */
function seedPockets(database: DatabaseSync): void {
  const row = database.prepare('SELECT COUNT(*) as n FROM pockets').get() as { n: number };
  const everSeeded = database.prepare("SELECT value FROM settings WHERE key = 'seeded_pockets'").get();
  if (row.n > 0 || everSeeded) return;

  const seeds: { name: string; description: string; hue: number }[] = [
    { name: 'Thesis', description: 'Arguments, sources, half-formed chapters.', hue: 265 },
    { name: 'Creative Writing', description: 'Characters, scenes, lines worth keeping.', hue: 330 },
    { name: 'Work', description: 'Ideas to try, things to remember.', hue: 190 },
  ];
  const insert = database.prepare(
    'INSERT INTO pockets (id, name, description, hue, sort_order, archived_at, created_at) VALUES (?,?,?,?,?,NULL,?)',
  );
  const nowIso = new Date().toISOString();
  seeds.forEach((seed, i) => {
    insert.run(crypto.randomUUID(), seed.name, seed.description, seed.hue, i, nowIso);
  });
  database.prepare("INSERT INTO settings (key, value) VALUES ('seeded_pockets', '1')").run();
}

export function plain<T>(row: unknown): T {
  return row as T;
}

export function plainAll<T>(rows: unknown[]): T[] {
  return rows.map((r) => plain<T>(r));
}

export function tx<T>(fn: () => T): T {
  getDb().exec('BEGIN');
  try {
    const result = fn();
    getDb().exec('COMMIT');
    return result;
  } catch (err) {
    getDb().exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(key, value);
}

export function newId(): string {
  return crypto.randomUUID();
}

export function now(): string {
  return new Date().toISOString();
}
