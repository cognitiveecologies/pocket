import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `npm run backup`
 *
 * Every scrap you have ever saved lives in one SQLite file. This copies it
 * safely — using SQLite's own backup, so it is consistent even if the app is
 * running and mid-write — and keeps the most recent 30.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SOURCE = resolve(ROOT, 'data', 'pocket.db');
const BACKUP_DIR = resolve(ROOT, 'backups');
const KEEP = 30;

if (!existsSync(SOURCE)) {
  console.error(`Nothing to back up yet — ${SOURCE} does not exist.`);
  process.exit(1);
}

mkdirSync(BACKUP_DIR, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = resolve(BACKUP_DIR, `pocket-${stamp}.db`);

const db = new DatabaseSync(SOURCE, { readOnly: true });
await backup(db, target);
db.close();

const old = readdirSync(BACKUP_DIR)
  .filter((f) => f.startsWith('pocket-') && f.endsWith('.db'))
  .sort()
  .reverse()
  .slice(KEEP);

for (const file of old) unlinkSync(resolve(BACKUP_DIR, file));

console.log(`Backed up to ${target}`);
if (old.length > 0) console.log(`Pruned ${old.length} older backup(s); keeping the newest ${KEEP}.`);
