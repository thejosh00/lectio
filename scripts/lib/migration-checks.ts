/**
 * The checks `check:migrations` and `realdiff` make on a copy after a checkout has opened (and so
 * migrated) it: the version it reached, SQLite's own integrity and foreign-key checks, and no table
 * gone or shrunk. One place, so the two scripts never drift. Counts and table names only, never content.
 */
import type {Database} from 'bun:sqlite';

/** Every table's row count. */
export function rowCounts(db: Database): Record<string, number> {
  const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{name: string}>;
  return Object.fromEntries(tables.map(t => [t.name, (db.query(`SELECT count(*) AS n FROM "${t.name}"`).get() as {n: number}).n]));
}

export function schemaVersion(db: Database): number {
  return (db.query('PRAGMA user_version').get() as {user_version: number}).user_version;
}

/** What a copy held before it was opened. */
export interface Before {
  version: number;
  counts: Record<string, number>;
}

export function snapshot(db: Database): Before {
  return {version: schemaVersion(db), counts: rowCounts(db)};
}

export interface MigrationCheck {
  from: number;
  to: number;
  problems: string[];
}

/** `wanted`: the version the opening checkout should have reached, when known. */
export function checkMigrated(before: Before, after: Database, wanted?: number): MigrationCheck {
  const problems: string[] = [];
  const to = schemaVersion(after);
  if (wanted !== undefined && to !== wanted) problems.push(`at version ${to}, wanted ${wanted}`);
  const integrity = (after.query('PRAGMA integrity_check').get() as {integrity_check: string}).integrity_check;
  if (integrity !== 'ok') problems.push(`integrity check: ${integrity}`);
  const orphans = after.query('PRAGMA foreign_key_check').all();
  if (orphans.length > 0) problems.push(`${orphans.length} rows break a foreign key`);
  const counts = rowCounts(after);
  for (const [table, n] of Object.entries(before.counts)) {
    if (counts[table] === undefined) problems.push(`table ${table} (${n} rows) is gone`);
    else if (counts[table]! < n) problems.push(`table ${table} went from ${n} rows to ${counts[table]}`);
  }
  return {from: before.version, to, problems};
}

/** `schema 13 → 14 ok`, or `schema 13 → 14: 1 problem`. */
export function describeCheck(check: MigrationCheck): string {
  const n = check.problems.length;
  return `schema ${check.from} → ${check.to} ${n === 0 ? 'ok' : `${n} problem${n === 1 ? '' : 's'}`}`;
}
