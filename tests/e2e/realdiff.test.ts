/**
 * realdiff on a stand-in backup: a seeded instance written as `backups/lectio-2026-12-19.db`, never
 * your own. Fixture heads are copies of this checkout's src with one small patch.
 */
import {afterAll, beforeAll, expect, test} from 'bun:test';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {realdiff} from '../../scripts/realdiff.ts';
import {seeds} from '../browser/seeds.ts';
import {RUST_CONCEPTS, ownershipLesson, startRun, submitLesson} from '../helpers/fixtures.ts';
import {startInstance} from '../helpers/instance.ts';

const ROOT = resolve(import.meta.dir, '..', '..');
let scratch: string;
let dataDir: string;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'lectio-realdiff-test-'));
  dataDir = join(scratch, 'data');
  mkdirSync(join(dataDir, 'backups'), {recursive: true});
  const lc = await startInstance();
  await seeds['everything']!(lc);
  // A second lesson, in a second subject, so an order can change.
  const subject = (await lc.j(['subject', 'add', 'Go concurrency', '--goal', 'read Go services', '--minutes', '15'])).json.subject.id as string;
  await lc.j(['concepts', 'upsert', subject, '--file', lc.file('concepts.json', RUST_CONCEPTS)], {as: 'agent:tutor'});
  const second = await submitLesson(lc, subject, await startRun(lc), ownershipLesson({title: 'Borrowing, the second day'}));
  if (second.code !== 0) throw new Error(`second lesson: ${second.stdout}`);
  lc.db.run(`VACUUM INTO '${join(dataDir, 'backups', 'lectio-2026-12-19.db')}'`);
  // A labelled backup, newer by name sort, that must never be picked.
  lc.db.run(`VACUUM INTO '${join(dataDir, 'backups', 'lectio-zz-before-restore.db')}'`);
  await lc.stop();
}, 60_000);

afterAll(() => rmSync(scratch, {recursive: true, force: true}));

/** A copy of this checkout's src with `patch` applied to one file. */
function fixtureHead(name: string, file: string, patch: (source: string) => string): string {
  const dir = join(scratch, name);
  cpSync(join(ROOT, 'src'), join(dir, 'src'), {recursive: true});
  for (const f of ['package.json', 'tsconfig.json']) if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(dir, f));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  const path = join(dir, file);
  const before = readFileSync(path, 'utf8');
  const after = patch(before);
  if (after === before) throw new Error(`the patch to ${file} changed nothing`);
  writeFileSync(path, after);
  return dir;
}

test('base against itself: nothing differs', async () => {
  const out = join(scratch, 'out-same');
  const started = performance.now();
  const result = await realdiff(ROOT, ROOT, out, dataDir);
  console.log(`${result.summary}(${((performance.now() - started) / 1000).toFixed(1)}s)`);
  expect(result.code).toBe(0);
  expect(result.summary).toContain('backup lectio-2026-12-19.db');
  expect(result.summary).toMatch(/schema (\d+) → \1 ok/);
  expect(result.summary).toMatch(/reads: \d+ compared, \d+ noise \(base vs base\), \d+ identical, 0 differ\n/);
  expect(readFileSync(join(out, 'summary.txt'), 'utf8')).toBe(result.summary);
}, 120_000);

test('a head that reverses /api/lessons reports only that route', async () => {
  const head = fixtureHead('head-lessons', 'src/server/routes/lessons.ts', s =>
    s.replace(/return \{lessons: listLessons\(([^;]*)\)\};/, 'return {lessons: listLessons($1).reverse()};'),
  );
  const out = join(scratch, 'out-lessons');
  const result = await realdiff(ROOT, head, out, dataDir);
  console.log(result.summary);
  expect(result.code).toBe(1);
  const differing = result.summary.split('\n').filter(l => /^  GET .*differs?$/.test(l)).map(l => l.trim().split(/\s+/)[1]);
  expect(differing).toEqual(['/api/lessons']);
  expect(readdirSync(join(out, 'detail', 'reads')).some(f => f.endsWith('.diff.json'))).toBe(true);
}, 120_000);

test('a base without the exports a side needs can\'t be compared', async () => {
  const base = fixtureHead('base-old', 'src/server/api.ts', s => s.replace('export function allRoutes', 'function allRoutes'));
  const result = await realdiff(base, ROOT, join(scratch, 'out-old'), dataDir);
  expect(result.code).toBe(3);
  expect(result.summary).toContain("base can't be compared");
}, 120_000);

/** A head with one more migration. */
const migrating = (sql: string) => (s: string) => s.replace('\n];\n', `\n  \`${sql}\`,\n];\n`);

test('a head migration that drops a table is a problem: exit 2', async () => {
  const head = fixtureHead('head-drop', 'src/db/database.ts', migrating('DROP TABLE marks;'));
  const result = await realdiff(ROOT, head, join(scratch, 'out-drop'), dataDir);
  expect(result.code).toBe(2);
  expect(result.summary).toMatch(/schema 14 → 15 1 problem\n  problem: table marks \(\d+ rows\) is gone\n/);
}, 120_000);

test('a head migration that adds a column is clean', async () => {
  const head = fixtureHead('head-column', 'src/db/database.ts', migrating('ALTER TABLE marks ADD COLUMN realdiff_extra TEXT;'));
  const result = await realdiff(ROOT, head, join(scratch, 'out-column'), dataDir);
  expect(result.summary).toContain('schema 14 → 15 ok');
  expect(result.code).toBeLessThan(2);
}, 120_000);

test('what differs between two runs of base is noise, not a difference', async () => {
  const clocked = (name: string) => fixtureHead(name, 'src/server/server.ts', s => s.replace("json({ok: true, version: VERSION,", 'json({ok: true, version: VERSION, wall: performance.now(),'));
  const base = clocked('base-clocked');
  const result = await realdiff(base, clocked('head-clocked'), join(scratch, 'out-noise'), dataDir);
  expect(result.code).toBe(0);
  expect(result.summary).toMatch(/reads: \d+ compared, 1 noise/);
  expect(result.summary).toContain('GET /api/health');
}, 120_000);
