/** The checks `check:migrations` and `realdiff` share: a table gone is a problem, an added column isn't. */
import {Database} from 'bun:sqlite';
import {expect, test} from 'bun:test';
import {checkMigrated, describeCheck, snapshot} from '../../scripts/lib/migration-checks.ts';

function db() {
  const d = new Database(':memory:');
  d.run('CREATE TABLE lessons (id TEXT PRIMARY KEY)');
  d.run('CREATE TABLE notes (id TEXT PRIMARY KEY)');
  d.run("INSERT INTO lessons VALUES ('a'), ('b')");
  d.run("INSERT INTO notes VALUES ('n')");
  d.run('PRAGMA user_version = 13');
  return d;
}

test('an added column is a clean migration', () => {
  const d = db();
  const before = snapshot(d);
  d.run('ALTER TABLE lessons ADD COLUMN extra TEXT');
  d.run('PRAGMA user_version = 14');
  const check = checkMigrated(before, d, 14);
  expect(check.problems).toEqual([]);
  expect(describeCheck(check)).toBe('schema 13 → 14 ok');
});

test('a dropped table, a lost row and a wrong version are problems', () => {
  const d = db();
  const before = snapshot(d);
  d.run('DROP TABLE notes');
  d.run("DELETE FROM lessons WHERE id = 'a'");
  d.run('PRAGMA user_version = 14');
  const check = checkMigrated(before, d, 15);
  expect(check.problems).toEqual(['at version 14, wanted 15', 'table lessons went from 2 rows to 1', 'table notes (1 rows) is gone']);
  expect(describeCheck(check)).toBe('schema 13 → 14 3 problems');
});
