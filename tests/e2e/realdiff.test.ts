/**
 * realdiff on a stand-in backup: a seeded instance written as `backups/lectio-2026-12-19.db`, never
 * your own. Fixture heads are copies of this checkout's src with one small patch.
 */
import {afterAll, beforeAll, expect, test} from 'bun:test';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {history} from '../../scripts/realdiff-history.ts';
import {realdiff} from '../../scripts/realdiff.ts';
import {SCHEMA_VERSION} from '../../src/db/database.ts';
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
  const result = await realdiff(ROOT, ROOT, out, dataDir, {pages: false});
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
  const result = await realdiff(ROOT, head, out, dataDir, {pages: false});
  console.log(result.summary);
  expect(result.code).toBe(1);
  const differing = result.summary.split('\n').filter(l => /^  GET .*differs?$/.test(l)).map(l => l.trim().split(/\s+/)[1]);
  expect(differing).toEqual(['/api/lessons']);
  expect(readdirSync(join(out, 'detail', 'reads')).some(f => f.endsWith('.diff.json'))).toBe(true);
}, 120_000);

test('a base without the exports a side needs can\'t be compared', async () => {
  const base = fixtureHead('base-old', 'src/server/api.ts', s => s.replace('export function allRoutes', 'function allRoutes'));
  const result = await realdiff(base, ROOT, join(scratch, 'out-old'), dataDir, {pages: false});
  expect(result.code).toBe(3);
  expect(result.summary).toContain("base can't be compared");
}, 120_000);

/** A head with one more migration. */
const migrating = (sql: string) => (s: string) => s.replace('\n];\n', `\n  \`${sql}\`,\n];\n`);

test('a head migration that drops a table is a problem: exit 2', async () => {
  const head = fixtureHead('head-drop', 'src/db/database.ts', migrating('DROP TABLE marks;'));
  const result = await realdiff(ROOT, head, join(scratch, 'out-drop'), dataDir, {pages: false});
  expect(result.code).toBe(2);
  expect(result.summary).toMatch(new RegExp(`schema ${SCHEMA_VERSION} → ${SCHEMA_VERSION + 1} 1 problem\n  problem: table marks \\(\\d+ rows\\) is gone\n`));
}, 120_000);

test('a head migration that adds a column is clean', async () => {
  const head = fixtureHead('head-column', 'src/db/database.ts', migrating('ALTER TABLE marks ADD COLUMN realdiff_extra TEXT;'));
  const result = await realdiff(ROOT, head, join(scratch, 'out-column'), dataDir, {pages: false});
  expect(result.summary).toContain(`schema ${SCHEMA_VERSION} → ${SCHEMA_VERSION + 1} ok`);
  expect(result.code).toBeLessThan(2);
}, 120_000);

test('what differs between two runs of base is noise, not a difference; without base-B it would differ', async () => {
  const clocked = (name: string) => fixtureHead(name, 'src/server/server.ts', s => s.replace("json({ok: true, version: VERSION,", 'json({ok: true, version: VERSION, wall: performance.now(),'));
  const base = clocked('base-clocked');
  const head = clocked('head-clocked');
  const green = await realdiff(base, head, join(scratch, 'out-noise'), dataDir, {pages: false});
  console.log(`with base-B:\n${green.summary}`);
  expect(green.code).toBe(0);
  expect(green.summary).toMatch(/reads: \d+ compared, 1 noise/);
  expect(green.summary).toContain('GET /api/health');
  // Red: the same pair, base run once, reports the clock as a difference.
  const red = await realdiff(base, head, join(scratch, 'out-noise-red'), dataDir, {baseB: false, pages: false});
  console.log(`without base-B:\n${red.summary}`);
  expect(red.code).toBe(1);
  expect(red.summary).toMatch(/GET \/api\/health +1 differs/);
}, 120_000);

test('summary.txt never carries response text; detail/ does', async () => {
  const WORD = 'Quixotrombulant';
  const head = fixtureHead('head-word', 'src/server/routes/lessons.ts', s =>
    s.replace(/return \{lessons: listLessons\(([^;]*)\)\};/, `return {lessons: listLessons($1).map(l => ({...l, title: \`\${l.title} ${WORD}\`}))};`),
  );
  const out = join(scratch, 'out-word');
  const result = await realdiff(ROOT, head, out, dataDir, {pages: false});
  expect(result.code).toBe(1);
  expect(readFileSync(join(out, 'summary.txt'), 'utf8')).not.toContain(WORD);
  const detail = readdirSync(join(out, 'detail', 'reads')).map(f => readFileSync(join(out, 'detail', 'reads', f), 'utf8')).join('\n');
  expect(detail).toContain(WORD);
}, 120_000);

test('a run that breaks says why in one line and exits 2', async () => {
  const empty = join(scratch, 'no-backups');
  mkdirSync(empty);
  const result = await realdiff(ROOT, ROOT, join(scratch, 'out-broken'), empty, {pages: false});
  expect(result.code).toBe(2);
  expect(result.summary).toMatch(/^lectio realdiff · broken run: no daily backups in .*\n$/);
  const head = fixtureHead('head-crash', 'src/server/server.ts', s => `throw new Error('the head will not start');\n${s}`);
  const crashed = await realdiff(ROOT, head, join(scratch, 'out-crash'), dataDir, {pages: false});
  expect(crashed.code).toBe(2);
  expect(crashed.summary).toContain("broken run: ");
  expect(readFileSync(join(scratch, 'out-crash', 'summary.txt'), 'utf8')).toBe(crashed.summary);
}, 120_000);

/**
 * An address beyond this machine. Not this machine's own LAN address: Seatbelt's "localhost" covers every
 * address of this machine, so the profile can't tell those apart from loopback.
 */
const OUTSIDE = 'http://1.1.1.1/';

test('under realdiff.sb a side can read neither your lectio nor the network; without it, it can', async () => {
  const online = await fetch(OUTSIDE, {signal: AbortSignal.timeout(3000)}).then(() => true, () => false);
  const home = join(scratch, 'planted-home');
  mkdirSync(join(home, '.lectio'), {recursive: true});
  writeFileSync(join(home, '.lectio', 'lectio.db'), 'the learner\'s own data');
  const probe = `
const PROBE: Record<string, string> = {};
try {
  (await import('node:fs')).readFileSync(\`\${process.env['HOME']}/.lectio/lectio.db\`);
  PROBE['read'] = 'read ~/.lectio/lectio.db';
} catch (error) {
  PROBE['read'] = \`refused: \${(error as {code?: string}).code}\`;
}
try {
  const url = ${JSON.stringify(OUTSIDE)};
  PROBE['fetch'] = \`fetched: \${(await fetch(url, {signal: AbortSignal.timeout(10000)})).status}\`;
} catch (error) {
  PROBE['fetch'] = \`refused: \${(error as Error).message}\`;
}
`;
  const head = fixtureHead('head-probe', 'src/server/api.ts', s => s.replace('const ROUTES: Route[] = [', `${probe}\nconst ROUTES: Route[] = [`).replace('handler: ctx => ({actor: ctx.actor,', 'handler: ctx => ({probe: PROBE, actor: ctx.actor,'));
  const probed = async (sandbox: boolean) => {
    const out = join(scratch, `out-probe-${sandbox}`);
    await realdiff(ROOT, head, out, dataDir, {sandbox, home, pages: false});
    return JSON.parse(readFileSync(join(out, 'detail', 'reads', '_api_whoami.head.json'), 'utf8')).body.probe;
  };
  const sandboxed = await probed(true);
  const open = await probed(false);
  console.log(`under realdiff.sb:   ${JSON.stringify(sandboxed)}\nwithout the profile: ${JSON.stringify(open)}${online ? '' : '\n(this machine is offline: the open fetch is not shown)'}`);
  expect(sandboxed.read).toBe('refused: EPERM');
  expect(sandboxed.fetch).toStartWith('refused: ');
  expect(open.read).toBe('read ~/.lectio/lectio.db');
  if (online) expect(open.fetch).toStartWith('fetched: ');
}, 120_000);

test('realdiff.sb denies by default: a file in home on no deny-list, and a write outside the copy, are refused too', async () => {
  const home = join(scratch, 'planted-home-2');
  mkdirSync(home, {recursive: true});
  writeFileSync(join(home, 'notes.txt'), 'private notes');
  const probe = `
const PROBE2: Record<string, string> = {};
const fs2 = await import('node:fs');
try { fs2.readFileSync(\`\${process.env['HOME']}/notes.txt\`, 'utf8'); PROBE2['read'] = 'read'; } catch (error) { PROBE2['read'] = \`refused: \${(error as {code?: string}).code}\`; }
try { fs2.writeFileSync(\`\${process.env['HOME']}/written.txt\`, 'x'); PROBE2['write'] = 'wrote'; } catch (error) { PROBE2['write'] = \`refused: \${(error as {code?: string}).code}\`; }
`;
  const head = fixtureHead('head-probe-2', 'src/server/api.ts', s => s.replace('const ROUTES: Route[] = [', `${probe}\nconst ROUTES: Route[] = [`).replace('handler: ctx => ({actor: ctx.actor,', 'handler: ctx => ({probe: PROBE2, actor: ctx.actor,'));
  const probed = async (sandbox: boolean) => {
    const out = join(scratch, `out-probe2-${sandbox}`);
    await realdiff(ROOT, head, out, dataDir, {sandbox, home, pages: false});
    return JSON.parse(readFileSync(join(out, 'detail', 'reads', '_api_whoami.head.json'), 'utf8')).body.probe;
  };
  const sandboxed = await probed(true);
  expect(sandboxed).toEqual({read: 'refused: EPERM', write: 'refused: EPERM'});
  expect(existsSync(join(home, 'written.txt'))).toBe(false);
  expect(await probed(false)).toEqual({read: 'read', write: 'wrote'});
}, 120_000);

test('pages: base against itself is identical; a head with one new label and a reversed /api/lessons reports exactly those pages and that route', async () => {
  const same = await realdiff(ROOT, ROOT, join(scratch, 'out-pages-same'), dataDir);
  console.log(same.summary);
  expect(same.code).toBe(0);
  expect(same.summary).toMatch(/\npages: \d+ compared, \d+ noise, \d+ identical, 0 differ\n/);
  const head = fixtureHead('head-label', 'src/server/routes/lessons.ts', s =>
    s.replace(/return \{lessons: listLessons\(([^;]*)\)\};/, 'return {lessons: listLessons($1).reverse()};'),
  );
  const today = join(head, 'src/web/Today.tsx');
  writeFileSync(today, readFileSync(today, 'utf8').replace('<h2 className="page">Today</h2>', '<h2 className="page">Today, again</h2>'));
  const out = join(scratch, 'out-pages-label');
  const result = await realdiff(ROOT, head, out, dataDir);
  console.log(result.summary);
  expect(result.code).toBe(1);
  const reported = result.summary.split('\n').filter(l => /^  .*differs?$/.test(l)).map(l => l.trim().replace(/\s+\d+ differs?$/, ''));
  // The library lists /api/lessons, so the reversed order shows there too, and rightly.
  expect(reported).toEqual(['GET /api/lessons', '#/', '#/library']);
  expect(readdirSync(join(out, 'detail', 'pages')).sort()).toEqual(['_.after.png', '_.before.png', '_.diff.png', '_library.after.png', '_library.before.png', '_library.diff.png']);
}, 300_000);

test('realdiff:history: one counts line per commit landed since the date, each against its parent; worktrees cleaned up', async () => {
  // A small repo of this checkout's src: an old commit (before the date), a README-only one, and one that reverses /api/lessons.
  const repo = join(scratch, 'history-repo');
  mkdirSync(repo);
  cpSync(join(ROOT, 'src'), join(repo, 'src'), {recursive: true});
  for (const f of ['package.json', 'tsconfig.json']) if (existsSync(join(ROOT, f))) cpSync(join(ROOT, f), join(repo, f));
  symlinkSync(join(ROOT, 'node_modules'), join(repo, 'node_modules'));
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  const git = (args: string[], date?: string) => {
    const env = {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid'};
    const run = Bun.spawnSync(['git', '-C', repo, ...args], {env: date === undefined ? env : {...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date}});
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return run.stdout.toString();
  };
  git(['init', '--quiet', '--initial-branch=main']);
  git(['add', '.']);
  git(['commit', '--quiet', '-m', 'old: before the date'], '2026-12-01T12:00:00Z');
  writeFileSync(join(repo, 'README.md'), 'words only\n');
  git(['add', 'README.md']);
  git(['commit', '--quiet', '-m', 'readme only'], '2026-12-10T12:00:00Z');
  const lessons = join(repo, 'src/server/routes/lessons.ts');
  writeFileSync(lessons, readFileSync(lessons, 'utf8').replace(/return \{lessons: listLessons\(([^;]*)\)\};/, 'return {lessons: listLessons($1).reverse()};'));
  git(['commit', '--quiet', '-am', 'reverse the lessons'], '2026-12-12T12:00:00Z');
  const [readme, reverse] = git(['log', '--reverse', '--format=%h', 'HEAD~2..HEAD']).trim().split('\n');

  const out = join(scratch, 'out-history');
  const result = await history(repo, '2026-12-05', out, dataDir, {pages: false});
  console.log(result.table);
  expect(result.code).toBe(0);
  expect(result.table).toBe(readFileSync(join(out, 'history.txt'), 'utf8'));
  expect(result.table.split('\n')).toEqual([
    'lectio realdiff:history · since 2026-12-05 · 2 commits',
    `${readme}  readme only`,
    expect.stringMatching(/^    reads 0 differ · pages - differ · schema (\d+) → \1 ok · exit 0$/),
    `${reverse}  reverse the lessons`,
    expect.stringMatching(/^    reads 1 differ · pages - differ · schema (\d+) → \1 ok · exit 1$/),
    '',
  ]);
  expect(readFileSync(join(out, reverse!, 'summary.txt'), 'utf8')).toMatch(/GET \/api\/lessons +1 differs/);
  expect(git(['worktree', 'list']).trim().split('\n')).toHaveLength(1);
}, 300_000);
