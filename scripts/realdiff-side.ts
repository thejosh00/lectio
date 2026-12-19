#!/usr/bin/env bun
/**
 * One side of `realdiff`: run with cwd = a checkout, it imports *that checkout's* server, starts it
 * in-process on `$LECTIO_DIR` (a throwaway copy) at a fixed clock, with no background job, and prints
 * one JSON line: its URL, a `you` token and its GET routes. It runs until it is killed.
 * A checkout missing one of the exports it needs exits 3: that build can't be compared.
 */
import {join} from 'node:path';

const root = process.cwd();
const dataDir = process.env['LECTIO_DIR'];
const now = process.env['REALDIFF_NOW'];
if (dataDir === undefined || now === undefined) {
  console.error('realdiff-side: LECTIO_DIR and REALDIFF_NOW are required');
  process.exit(2);
}

let mods: {server: any; api: any; auth: any; database: any};
try {
  mods = {
    server: await import(join(root, 'src/server/server.ts')),
    api: await import(join(root, 'src/server/api.ts')),
    auth: await import(join(root, 'src/db/auth.ts')),
    database: await import(join(root, 'src/db/database.ts')),
  };
} catch (error) {
  console.error(`realdiff-side: can't load the checkout: ${(error as Error).message}`);
  process.exit(3);
}
const missing = [
  ['startServer', mods.server.startServer],
  ['allRoutes', mods.api.allRoutes],
  ['createToken', mods.auth.createToken],
  ['openDatabase', mods.database.openDatabase],
  ['DB_FILE', mods.database.DB_FILE],
].filter(([, v]) => v === undefined).map(([name]) => name);
if (missing.length > 0) {
  console.error(`realdiff-side: the checkout has no ${missing.join(', ')}`);
  process.exit(3);
}

const db = mods.database.openDatabase(join(dataDir, mods.database.DB_FILE));
const server = mods.server.startServer({db, dataDir, port: 0, hostname: '127.0.0.1', now: () => now, log: () => undefined});
const token = mods.auth.createToken(db, 'you', now);
const routes = (mods.api.allRoutes() as Array<{method: string; path: string; names: string[]}>)
  .filter(r => r.method === 'GET')
  .map(r => ({path: r.path, names: r.names}));
console.log(JSON.stringify({url: server.url.toString().replace(/\/$/, ''), token, routes}));

async function stop() {
  await server.stop(true);
  db.close();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
