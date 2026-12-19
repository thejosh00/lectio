#!/usr/bin/env bun
/**
 * `bun run realdiff:history -- --since <date> <out-dir>`: for each commit landed on main since the
 * date (first-parent, oldest first), check out its parent and itself in temporary worktrees and run
 * realdiff between them on copies of your newest daily backup. One counts line per commit, in
 * `<out>/history.txt` and on stdout; each commit's own summary and detail sit in `<out>/<short>/`.
 *
 * Counts and commit subjects only, never response text. The worktrees are removed afterwards; the
 * repository's branches and your data directory are only read.
 *
 * Exit 0 when every commit ran (differences are facts, not failures), 2 when any run broke.
 */
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {dataDirFrom} from '../src/config.ts';
import {realdiff, type Options} from './realdiff.ts';

export interface Commit {
  sha: string;
  short: string;
  subject: string;
  parent: string | undefined;
}

function git(repo: string, args: string[]): string {
  const run = Bun.spawnSync(['git', '-C', repo, ...args], {stderr: 'pipe'});
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString().trim()}`);
  return run.stdout.toString();
}

/** The commits landed on `ref` since `since` (a git date), oldest first, first-parent only. */
export function commitsSince(repo: string, since: string, ref = 'main'): Commit[] {
  const out = git(repo, ['log', '--first-parent', '--reverse', `--since=${since}`, '--format=%H%x09%h%x09%P%x09%s', ref]);
  return out
    .split('\n')
    .filter(l => l.length > 0)
    .map(line => {
      const [sha, short, parents, ...subject] = line.split('\t');
      return {sha: sha!, short: short!, parent: parents!.split(' ')[0] || undefined, subject: subject.join('\t')};
    });
}

/** "reads N differ · pages N differ · schema a → b ok", lifted from a realdiff summary's counts. */
export function countsOf(summary: string): string {
  const reads = /^reads: .*?(\d+) differs?$/m.exec(summary)?.[1];
  const pages = /^pages: .*?(\d+) differs?$/m.exec(summary)?.[1];
  const schema = /· (schema [^\n]*)$/m.exec(summary.split('\n')[0]!)?.[1];
  const parts = [`reads ${reads ?? '?'} differ`, `pages ${pages ?? (/^pages: not compared/m.test(summary) ? '-' : '?')} differ`];
  if (schema !== undefined) parts.push(schema);
  return parts.join(' · ');
}

export interface HistoryResult {
  code: 0 | 2;
  table: string;
}

export async function history(repo: string, since: string, out: string, dataDir: string, options: Options & {ref?: string} = {}): Promise<HistoryResult> {
  const commits = commitsSince(repo, since, options.ref);
  mkdirSync(out, {recursive: true});
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'lectio-realdiff-history-')));
  const modules = join(repo, 'node_modules');
  const lines = [`lectio realdiff:history · since ${since} · ${commits.length} ${commits.length === 1 ? 'commit' : 'commits'}`];
  let broken = false;
  const add = (sha: string, dir: string) => {
    git(repo, ['worktree', 'add', '--detach', '--quiet', dir, sha]);
    if (existsSync(modules)) symlinkSync(realpathSync(modules), join(dir, 'node_modules'));
  };
  try {
    for (const commit of commits) {
      const label = `${commit.short}  ${commit.subject.slice(0, 60)}`;
      if (commit.parent === undefined) {
        lines.push(`${label}\n    no parent: not compared`);
        continue;
      }
      const base = join(work, `${commit.short}-parent`);
      const head = join(work, commit.short);
      try {
        add(commit.parent, base);
        add(commit.sha, head);
        const result = await realdiff(base, head, join(out, commit.short), dataDir, options);
        if (result.code === 2) broken = true;
        const what = result.code === 3 ? "base can't be compared" : result.code === 2 ? `broken run · ${countsOf(result.summary)}` : countsOf(result.summary);
        lines.push(`${label}\n    ${what} · exit ${result.code}`);
      } catch (error) {
        broken = true;
        lines.push(`${label}\n    broken run: ${String((error as Error).message).split('\n')[0]!.slice(0, 200)}`);
      } finally {
        for (const dir of [base, head]) if (existsSync(dir)) Bun.spawnSync(['git', '-C', repo, 'worktree', 'remove', '--force', dir]);
      }
    }
  } finally {
    rmSync(work, {recursive: true, force: true});
    Bun.spawnSync(['git', '-C', repo, 'worktree', 'prune']);
  }
  const table = `${lines.join('\n')}\n`;
  writeFileSync(join(out, 'history.txt'), table);
  return {code: broken ? 2 : 0, table};
}

if (import.meta.main) {
  const args = process.argv.slice(2).filter(a => a !== '--');
  const at = args.indexOf('--since');
  const since = at >= 0 ? args[at + 1] : undefined;
  const rest = at >= 0 ? args.filter((_, i) => i !== at && i !== at + 1) : args;
  const out = rest[0];
  if (since === undefined || out === undefined || rest.length !== 1) {
    console.error('usage: bun run realdiff:history -- --since <date> <out-dir>');
    process.exit(2);
  }
  const repo = resolve(import.meta.dir, '..');
  const started = performance.now();
  const result = await history(repo, since, resolve(out), dataDirFrom(process.env));
  process.stdout.write(result.table);
  console.log(`(${((performance.now() - started) / 1000).toFixed(1)}s)`);
  process.exit(result.code);
}
