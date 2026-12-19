#!/usr/bin/env bun
/**
 * `bun run check:migrations`: run this checkout's migrations on a copy of your newest backup, and
 * see that nothing was lost and the app still answers. Your data directory is only ever read, and
 * this prints counts and table names, never content. Exits non-zero on any problem.
 */
import {Database} from 'bun:sqlite';
import {homedir} from 'node:os';
import {basename, join} from 'node:path';
import {DB_FILE, SCHEMA_VERSION} from '../src/db/database.ts';
import {copyNewestBackup, serve} from '../tests/browser/real-copy.ts';
import {checkMigrated, snapshot} from './lib/migration-checks.ts';

const dataDir = process.env['LECTIO_DIR'] ?? join(homedir(), '.lectio');
const {dir, source} = copyNewestBackup(dataDir);
const before = new Database(join(dir, DB_FILE), {readonly: true});
const counted = snapshot(before);
before.close();

const app = serve(dir);
const {from: fromVersion, to: version, problems} = checkMigrated(counted, app.db, SCHEMA_VERSION);
for (const path of ['/api/today', '/api/subjects', '/api/progress', '/api/questions?status=all', '/api/proposals']) {
  const response = await fetch(`${app.url}${path}`, {headers: {authorization: `Bearer ${app.token}`}});
  if (!response.ok) problems.push(`${path} answered ${response.status}`);
}
await app.stop();

const rows = Object.values(counted.counts).reduce((sum, n) => sum + n, 0);
console.log(`${basename(source)}: version ${fromVersion} → ${version}, ${Object.keys(counted.counts).length} tables, ${rows} rows`);
if (problems.length > 0) {
  for (const problem of problems) console.error(`problem: ${problem}`);
  process.exit(1);
}
console.log('nothing lost, integrity ok, the app answers');
process.exit(0);
