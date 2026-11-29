/** The chat's `claude`, swapped for tests/helpers/fake-claude.sh, which records what it was sent. */
import {chmodSync, copyFileSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setSetting} from '../../src/db/settings.ts';
import type {Instance} from './instance.ts';

export function fakeClaude(lc: Instance) {
  const dir = join(lc.dir, 'fake-claude');
  mkdirSync(dir, {recursive: true});
  const path = join(dir, 'claude');
  copyFileSync(join(import.meta.dir, 'fake-claude.sh'), path);
  chmodSync(path, 0o755);
  setSetting(lc.db, 'claude_path', path);
  return {
    /** What the last turn sent on stdin. */
    stdin: () => readFileSync(join(dir, 'stdin.txt'), 'utf8'),
  };
}
