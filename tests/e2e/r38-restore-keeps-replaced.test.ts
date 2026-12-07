/**
 * R38: a restore keeps every committed write of the database it replaces in
 * `lectio.db.before-restore` (those still in -wal too), or refuses with exit 4 and touches nothing.
 */
import {Database} from 'bun:sqlite';
import {afterEach, beforeEach, expect, test} from 'bun:test';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {run} from '../../src/cli.ts';
import {EXIT_UNAVAILABLE} from '../../src/core/errors.ts';
import {BACKUP_DIR, restoreBackup, takeBackup} from '../../src/db/backup.ts';
import {DB_FILE, openDatabase} from '../../src/db/database.ts';

let dir: string;
let path: string;
let backup: string;
let other: Database | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lectio-r38-'));
  path = join(dir, DB_FILE);
  const db = openDatabase(path);
  backup = takeBackup(db, join(dir, BACKUP_DIR), 'lectio-2026-12-01.db');
  db.close();
});
afterEach(() => {
  other?.close();
  other = undefined;
  rmSync(dir, {recursive: true, force: true});
});

/** A second connection, held open, that never checkpoints: its commits stay in -wal. */
function holdOpen(): Database {
  other = new Database(path);
  other.exec('PRAGMA wal_autocheckpoint = 0');
  other.query("INSERT INTO settings (key, value) VALUES ('r38-only-in-the-wal', 'yes')").run();
  return other;
}

// Read-write, so a copy still in WAL mode (as the old copyFileSync left it) opens too.
const keptValue = (file: string) => {
  const db = new Database(file, {readwrite: true});
  try {
    return db.query("SELECT value FROM settings WHERE key = 'r38-only-in-the-wal'").get();
  } finally {
    db.close();
  }
};

test('rows committed but only in -wal are in lectio.db.before-restore after a restore', () => {
  holdOpen();
  expect(readFileSync(`${path}-wal`).length).toBeGreaterThan(0);
  const result = restoreBackup(dir, backup);
  expect(result.previous).toBe(`${path}.before-restore`);
  expect(keptValue(`${path}.before-restore`)).toEqual({value: 'yes'});
  expect(keptValue(path)).toBeNull();
});

test('a restore while another connection holds the write lock exits 4 and leaves lectio.db, -wal and before-restore byte-identical', async () => {
  const writer = holdOpen();
  writeFileSync(`${path}.before-restore`, 'an earlier restore kept this');
  writer.exec('BEGIN IMMEDIATE');
  writer.query("INSERT INTO settings (key, value) VALUES ('r38-uncommitted', 'yes')").run();
  const files = [path, `${path}-wal`, `${path}.before-restore`];
  const before = files.map(file => readFileSync(file));

  let thrown: unknown;
  try {
    restoreBackup(dir, backup);
  } catch (error) {
    thrown = error;
  }
  expect((thrown as {code?: number} | undefined)?.code).toBe(EXIT_UNAVAILABLE);
  expect(String(thrown)).toContain('lectio service stop');

  const err: string[] = [];
  const code = await run({argv: ['backup', 'restore', backup], out: () => {}, err: l => err.push(l ?? ''), env: {LECTIO_DIR: dir, LECTIO_URL: 'http://127.0.0.1:1'}});
  expect(code).toBe(EXIT_UNAVAILABLE);
  expect(err.join('\n')).toContain('the database is in use; stop the server (lectio service stop)');

  for (const [i, file] of files.entries()) expect(readFileSync(file).equals(before[i] as Buffer)).toBe(true);
  expect(existsSync(`${path}.before-restore.partial`)).toBe(false);
  writer.exec('ROLLBACK');
});
