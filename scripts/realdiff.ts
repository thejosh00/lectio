#!/usr/bin/env bun
/**
 * `bun run realdiff <base-checkout> <head-checkout> <out-dir>`: run two builds of lectio on copies of
 * your newest daily backup and say, in counts only, which reads came out different.
 *
 * Base runs twice (base-A, base-B) and head once, each from its own checkout on its own untouched
 * copy, at one fixed clock. What differs between the two base runs is noise and is dropped from base
 * vs head. `<out>/summary.txt` has counts and route templates, never response text; `<out>/detail/`
 * keeps the normalised responses and diffs, and stays on this machine. Your data directory is only read.
 *
 * Exit 0: nothing differs. 1: something does (a fact, not a failure). 2: a broken run. 3: base
 * can't be compared (it lacks what a side needs).
 *
 * Every side runs under scripts/realdiff.sb; pages are compared by lib/realdiff-pages.ts.
 * `realdiff:history` (scripts/realdiff-history.ts) runs it per landed commit.
 */
import {Database} from 'bun:sqlite';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {dataDirFrom} from '../src/config.ts';
import {DB_FILE} from '../src/db/database.ts';
import {copyBackupInto, newestDailyBackup} from '../tests/browser/real-copy.ts';
import {comparePages} from './lib/realdiff-pages.ts';
import {checkMigrated, describeCheck, snapshot, type MigrationCheck} from './lib/migration-checks.ts';

const SIDE = join(import.meta.dir, 'realdiff-side.ts');
const PROFILE = join(import.meta.dir, 'realdiff.sb');

export interface Options {
  /** Run each side under realdiff.sb (default). Off only in the test that shows what the profile refuses. */
  sandbox?: boolean;
  /** The HOME each side is given (default yours). */
  home?: string;
  /** Run base a second time to measure noise (default). Off only to show what noise cancelling does. */
  baseB?: boolean;
  /** Screenshot and compare the pages (default). Tests about reads alone turn it off. */
  pages?: boolean;
}

export class CantCompare extends Error {}

interface Side {
  url: string;
  token: string;
  routes: Array<{path: string; names: string[]}>;
  stop(): Promise<void>;
}

/** realdiff.sb's parameters for one side: what it may read (system, bun, checkout, modules, side script) and its copy. */
function profileParams(checkout: string, copy: string, sandbox: {data: string; home: string}): string[] {
  const bun = realpathSync(Bun.which('bun') ?? process.execPath);
  const modules = join(checkout, 'node_modules');
  const resolvedModules = existsSync(modules) ? realpathSync(modules) : realpathSync(checkout);
  return [
    `HOME=${realpathSync(sandbox.home)}`,
    `REAL_HOME=${homedir()}`,
    `DATA=${realpathSync(sandbox.data)}`,
    `CHECKOUT=${realpathSync(checkout)}`,
    `MODULES=${resolvedModules}`,
    `MODULES_PARENT=${dirname(resolvedModules)}`,
    `SCRIPTS=${realpathSync(import.meta.dir)}`,
    // The install prefix (…/Cellar/bun/<v>, or ~/.bun), not just bin/: bun reads beside itself.
    `BUN=${dirname(dirname(bun))}`,
    `COPY=${realpathSync(copy)}`,
  ];
}

/** Start one side: a child bun from its checkout, on its copy. */
export async function startSide(checkout: string, dataDir: string, now: string, sandbox: {data: string; home: string} | undefined, home: string): Promise<Side> {
  const bun = ['bun', SIDE];
  const command = sandbox === undefined ? bun : ['sandbox-exec', '-f', PROFILE, ...profileParams(checkout, dataDir, sandbox).flatMap(p => ['-D', p]), ...bun];
  const child = Bun.spawn(command, {
    cwd: checkout,
    env: {PATH: process.env['PATH'] ?? '', HOME: home, LECTIO_DIR: dataDir, REALDIFF_NOW: now, TZ: 'America/Chicago'},
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const reader = child.stdout.getReader();
  let text = '';
  while (!text.includes('\n')) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += new TextDecoder().decode(chunk.value);
  }
  if (!text.includes('\n')) {
    const code = await child.exited;
    const err = await new Response(child.stderr).text();
    if (code === 3) throw new CantCompare(`${checkout}: ${err.trim()}`);
    throw new Error(`${checkout} didn't start (exit ${code}): ${err.trim()}`);
  }
  reader.releaseLock();
  const started = JSON.parse(text.slice(0, text.indexOf('\n')));
  return {
    ...started,
    async stop() {
      child.kill('SIGTERM');
      await child.exited;
    },
  };
}

/** The ids a route's parameter can be filled with, by the path segment before it, read from a copy before it is opened. */
export function readIds(dbPath: string): Record<string, string[]> {
  const db = new Database(dbPath, {readonly: true});
  const ids = (sql: string) => {
    try {
      return (db.query(sql).all() as Array<{id: string}>).map(r => r.id);
    } catch {
      return [];
    }
  };
  const tables = ['subjects', 'lessons', 'blocks', 'quizzes', 'questions', 'attempts', 'proposals', 'chats', 'assets'];
  const found: Record<string, string[]> = Object.fromEntries(tables.map(t => [t, ids(`SELECT id FROM "${t}" ORDER BY id`)]));
  found['settings'] = ids('SELECT key AS id FROM settings ORDER BY key');
  db.close();
  return found;
}

/** Every concrete read: [template, path]. A parameter we have no ids for is skipped, and said. */
export function readPaths(routes: Side['routes'], ids: Record<string, string[]>): {reads: Array<[string, string]>; unfilled: string[]} {
  const reads: Array<[string, string]> = [['/api/health', '/api/health']];
  const unfilled: string[] = [];
  for (const route of routes) {
    if (route.names.length === 0) {
      reads.push([route.path, route.path]);
      continue;
    }
    if (route.names.length > 1) {
      unfilled.push(route.path);
      continue;
    }
    const segment = route.path.split('/').at(route.path.split('/').findIndex(s => s.startsWith(':')) - 1)!;
    const pool = ids[segment];
    if (pool === undefined) {
      unfilled.push(route.path);
      continue;
    }
    for (const id of pool) reads.push([route.path, route.path.replace(/:[a-z_]+/, encodeURIComponent(id))]);
  }
  for (const id of ids['assets'] ?? []) reads.push(['/assets/:id', `/assets/${encodeURIComponent(id)}`]);
  return {reads, unfilled};
}

const DROPPED = /^(started|started_at|commit)$|token|session/i;

/** Sorted keys, the per-run fields gone. */
export function normalise(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalise);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .filter(k => !DROPPED.test(k))
        .sort()
        .map(k => [k, normalise((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

async function fetchRead(side: Side, path: string): Promise<unknown> {
  const response = await fetch(`${side.url}${path}`, {headers: {authorization: `Bearer ${side.token}`}});
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('json')) return normalise({status: response.status, body: await response.json()});
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {status: response.status, type, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length};
}

/** The JSON paths where two values differ. */
export function differences(a: unknown, b: unknown, at = '$'): string[] {
  if (a === b) return [];
  const aObj = a !== null && typeof a === 'object';
  const bObj = b !== null && typeof b === 'object';
  if (!aObj || !bObj || Array.isArray(a) !== Array.isArray(b)) return [at];
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  return [...keys].flatMap(k => differences((a as any)[k], (b as any)[k], Array.isArray(a) ? `${at}[${k}]` : `${at}.${k}`));
}

/** `value` with what is at each noisy path replaced, so noise can't make base and head differ. */
function mask(value: unknown, noisy: Set<string>, at = '$'): unknown {
  if (noisy.has(at)) return '<noise>';
  if (Array.isArray(value)) return value.map((v, i) => mask(v, noisy, `${at}[${i}]`));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mask(v, noisy, `${at}.${k}`)]));
  return value;
}

export type Verdict = 'identical' | 'noise' | 'differs';

/** base-A vs base-B is noise; base vs head, with the noise masked, is the answer. */
export function judge(a: unknown, b: unknown, head: unknown): {verdict: Verdict; paths: string[]} {
  const noisy = new Set(differences(a, b));
  const paths = differences(mask(a, noisy), mask(head, noisy));
  if (paths.length > 0) return {verdict: 'differs', paths};
  return {verdict: noisy.size > 0 ? 'noise' : 'identical', paths: []};
}

function gitShort(checkout: string): string {
  const out = Bun.spawnSync(['git', '-C', checkout, 'rev-parse', '--short', 'HEAD'], {stderr: 'ignore'});
  return out.exitCode === 0 ? out.stdout.toString().trim() : basename(checkout);
}

/** An error's first line only: a child's stderr can say more than a summary should. */
function firstLine(error: unknown): string {
  return String(error instanceof Error ? error.message : error).split('\n')[0]!.slice(0, 200);
}

const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s + ' '.repeat(n - s.length));

export interface Result {
  code: 0 | 1 | 2 | 3;
  summary: string;
}

export async function realdiff(baseCheckout: string, headCheckout: string, out: string, dataDir: string, options: Options = {}): Promise<Result> {
  const home = options.home ?? homedir();
  const sandbox = options.sandbox === false ? undefined : {data: dataDir, home};
  mkdirSync(join(out, 'detail', 'reads'), {recursive: true});
  const finish = (code: Result['code'], summary: string): Result => {
    writeFileSync(join(out, 'summary.txt'), summary);
    return {code, summary};
  };
  let source: string;
  try {
    source = newestDailyBackup(dataDir);
  } catch (error) {
    return finish(2, `lectio realdiff · broken run: ${firstLine(error)}\n`);
  }
  const work = mkdtempSync(join(tmpdir(), 'lectio-realdiff-'));
  const sides: Side[] = [];
  let header = `lectio realdiff · backup ${basename(source)}`;
  try {
    const dirs = {baseA: join(work, 'base-A'), baseB: join(work, 'base-B'), head: join(work, 'head')};
    for (const dir of Object.values(dirs)) {
      mkdirSync(dir);
      copyBackupInto(dataDir, source, dir);
    }
    const ids = readIds(join(dirs.baseA, DB_FILE));
    const before = (() => {
      const db = new Database(join(dirs.head, DB_FILE), {readonly: true});
      const taken = snapshot(db);
      db.close();
      return taken;
    })();
    // Noon in Chicago on the backup's day: one clock for all three.
    const now = `${/lectio-(\d{4}-\d{2}-\d{2})\.db$/.exec(source)![1]}T18:00:00Z`;
    header = `lectio realdiff ${gitShort(baseCheckout)} → ${gitShort(headCheckout)} · backup ${basename(source)}`;

    let baseA: Side;
    let baseB: Side;
    try {
      baseA = await startSide(baseCheckout, dirs.baseA, now, sandbox, home);
      sides.push(baseA);
      baseB = options.baseB === false ? baseA : await startSide(baseCheckout, dirs.baseB, now, sandbox, home);
      if (baseB !== baseA) sides.push(baseB);
    } catch (error) {
      if (error instanceof CantCompare) return finish(3, `${header}\nbase can't be compared: ${error.message}\n`);
      throw error;
    }
    const head = await startSide(headCheckout, dirs.head, now, sandbox, home);
    sides.push(head);

    const {reads, unfilled} = readPaths(baseA.routes, ids);
    const headTemplates = new Set(head.routes.map(r => r.path));
    const counts = {compared: 0, noise: 0, identical: 0, differs: 0};
    const byTemplate = new Map<string, number>();
    const noiseByTemplate = new Map<string, number>();
    for (const [template, path] of reads) {
      const [a, h] = await Promise.all([fetchRead(baseA, path), fetchRead(head, path)]);
      const b = baseB === baseA ? a : await fetchRead(baseB, path);
      const {verdict, paths} = judge(a, b, h);
      counts.compared++;
      counts[verdict]++;
      const name = path.replace(/[^A-Za-z0-9._-]+/g, '_');
      if (verdict === 'differs') {
        byTemplate.set(template, (byTemplate.get(template) ?? 0) + 1);
        writeFileSync(join(out, 'detail', 'reads', `${name}.base.json`), JSON.stringify(a, null, 2));
        writeFileSync(join(out, 'detail', 'reads', `${name}.head.json`), JSON.stringify(h, null, 2));
        writeFileSync(join(out, 'detail', 'reads', `${name}.diff.json`), JSON.stringify({path, differences: paths}, null, 2));
      } else if (verdict === 'noise') {
        noiseByTemplate.set(template, (noiseByTemplate.get(template) ?? 0) + 1);
        writeFileSync(join(out, 'detail', 'reads', `${name}.noise.json`), JSON.stringify({path, differences: differences(a, b)}, null, 2));
      }
    }
    const newInHead = head.routes.filter(r => !baseA.routes.some(b => b.path === r.path)).map(r => r.path);
    const goneInHead = baseA.routes.filter(r => !headTemplates.has(r.path)).map(r => r.path);

    const pages = options.pages === false ? undefined : await comparePages({a: baseA, b: baseB, head}, ids, now, out);
    for (const side of sides.splice(0)) await side.stop();
    const migrated = new Database(join(dirs.head, DB_FILE), {readonly: true});
    const migration: MigrationCheck = checkMigrated(before, migrated);
    migrated.close();

    const lines = [`${header} · ${describeCheck(migration)}`];
    for (const problem of migration.problems) lines.push(`  problem: ${problem}`);
    lines.push(`reads: ${counts.compared} compared, ${counts.noise} noise (base vs base), ${counts.identical} identical, ${counts.differs} differ`);
    for (const [template, n] of [...byTemplate].sort()) lines.push(`  ${pad(`GET ${template}`, 32)} ${n} ${n === 1 ? 'differs' : 'differ'}`);
    for (const [template, n] of [...noiseByTemplate].sort()) lines.push(`  ${pad(`GET ${template}`, 32)} ${n} noise`);
    if (unfilled.length > 0) lines.push(`  not walked (no ids for the parameter): ${unfilled.join(', ')}`);
    if (newInHead.length > 0) lines.push(`  new in head, not compared: ${newInHead.join(', ')}`);
    if (goneInHead.length > 0) lines.push(`  gone in head: ${goneInHead.join(', ')}`);
    if (pages === undefined) lines.push('pages: not compared');
    else {
      lines.push(`pages: ${pages.compared} compared, ${pages.noise} noise, ${pages.identical} identical, ${pages.differs} ${pages.differs === 1 ? 'differs' : 'differ'}`);
      for (const [template, n] of [...pages.byTemplate].sort()) lines.push(`  ${pad(template, 32)} ${n} ${n === 1 ? 'differs' : 'differ'}`);
      for (const [template, n] of [...pages.noiseByTemplate].sort()) lines.push(`  ${pad(template, 32)} ${n} noise`);
    }
    const code = migration.problems.length > 0 ? 2 : counts.differs + (pages?.differs ?? 0) > 0 ? 1 : 0;
    return finish(code, `${lines.join('\n')}\n`);
  } catch (error) {
    return finish(2, `${header}\nbroken run: ${firstLine(error)}\n`);
  } finally {
    for (const side of sides) await side.stop();
    rmSync(work, {recursive: true, force: true});
  }
}

if (import.meta.main) {
  const [base, head, out] = process.argv.slice(2);
  if (base === undefined || head === undefined || out === undefined) {
    console.error('usage: bun run realdiff <base-checkout> <head-checkout> <out-dir>');
    process.exit(2);
  }
  const started = performance.now();
  try {
    const result = await realdiff(resolve(base), resolve(head), resolve(out), dataDirFrom(process.env));
    process.stdout.write(result.summary);
    console.log(`(${((performance.now() - started) / 1000).toFixed(1)}s)`);
    process.exit(result.code);
  } catch (error) {
    console.error(`realdiff: broken run: ${(error as Error).message}`);
    process.exit(2);
  }
}
