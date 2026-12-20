/**
 * #11: headless Chrome inside someone else's sandbox. Chrome can't apply its own Seatbelt
 * profile inside another, so its helpers die at once; a launch that dies like that is tried
 * once more with `--no-sandbox`, and the checks say so in `chrome_sandbox`. Chrome's own
 * sandbox is never turned off while it works.
 *
 * A fake Chrome (a shell script) plays each case; the real one, under `sandbox-exec`, is below.
 */
import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromeSandbox, dumpDom, resetChromeSandbox, sandboxRefused} from '../../src/local/chrome.ts';
import {chromePath, realToolDeps} from '../../src/local/tools.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lectio-fake-chrome-'));
  resetChromeSandbox();
  delete process.env['LECTIO_CHROME_NO_SANDBOX'];
});
afterEach(() => {
  rmSync(dir, {recursive: true, force: true});
  resetChromeSandbox();
  delete process.env['LECTIO_CHROME_NO_SANDBOX'];
});

/** A fake Chrome that logs each launch's flags, then runs `body` (sh, with $* the flags). */
function fake(body: string): {path: string; launches: () => string[]} {
  const path = join(dir, 'chrome');
  const log = join(dir, 'launches');
  writeFileSync(log, '');
  writeFileSync(path, `#!/bin/sh\necho "$*" >> '${log}'\n${body}\n`);
  chmodSync(path, 0o755);
  return {path, launches: () => readFileSync(log, 'utf8').split('\n').filter(line => line !== '')};
}

/** Like Chrome inside another Seatbelt profile: dies with 133 unless told --no-sandbox. */
const INSIDE_A_SANDBOX = `case "$*" in *--no-sandbox*) echo '<p>drawn</p>';; *) echo "[FATAL] GPU process isn't usable. Goodbye." >&2; exit 133;; esac`;

describe('a launch that dies the way Chrome does inside another sandbox', () => {
  test('is tried once more without its own sandbox, and every launch after goes straight there', async () => {
    const chrome = fake(INSIDE_A_SANDBOX);
    expect(await dumpDom(chrome.path, 'http://127.0.0.1:1/')).toBe('<p>drawn</p>\n');
    expect(chromeSandbox()).toBe(false);
    expect(await dumpDom(chrome.path, 'http://127.0.0.1:1/')).toBe('<p>drawn</p>\n');
    const launches = chrome.launches();
    expect(launches).toHaveLength(3);
    expect(launches.map(l => l.includes('--no-sandbox'))).toEqual([false, true, true]);
  });

  test('a signal is the same: Chrome killed before it drew anything', async () => {
    const chrome = fake(`case "$*" in *--no-sandbox*) echo ok;; *) kill -TRAP $$;; esac`);
    expect(await dumpDom(chrome.path, 'http://127.0.0.1:1/')).toBe('ok\n');
    expect(chromeSandbox()).toBe(false);
  });

  test('if it dies without its sandbox too, the error says so and says what Chrome said', async () => {
    const chrome = fake(`echo "[FATAL] GPU process isn't usable. Goodbye." >&2; exit 133`);
    await expect(dumpDom(chrome.path, 'http://127.0.0.1:1/')).rejects.toThrow("Chrome exited with 133: [FATAL] GPU process isn't usable. Goodbye.");
    expect(chrome.launches()).toHaveLength(2);
  });
});

describe("Chrome's own sandbox stays on while it works", () => {
  test('a launch that works never gets --no-sandbox', async () => {
    const chrome = fake(`echo '<p>drawn</p>'`);
    await dumpDom(chrome.path, 'http://127.0.0.1:1/');
    await dumpDom(chrome.path, 'http://127.0.0.1:1/');
    expect(chromeSandbox()).toBe(true);
    expect(chrome.launches().some(l => l.includes('--no-sandbox'))).toBe(false);
  });

  test('another failure is not retried, and leaves the sandbox on', async () => {
    const chrome = fake(`echo 'cannot open the page' >&2; exit 1`);
    await expect(dumpDom(chrome.path, 'http://127.0.0.1:1/')).rejects.toThrow('Chrome exited with 1: cannot open the page');
    expect(chrome.launches()).toHaveLength(1);
    expect(chromeSandbox()).toBe(null);
  });

  test('LECTIO_CHROME_NO_SANDBOX=1 asks for --no-sandbox from the start', async () => {
    process.env['LECTIO_CHROME_NO_SANDBOX'] = '1';
    const chrome = fake(`echo ok`);
    await dumpDom(chrome.path, 'http://127.0.0.1:1/');
    expect(chrome.launches()).toEqual([expect.stringContaining('--no-sandbox')]);
    expect(chromeSandbox()).toBe(false);
  });

  test('what counts as a refused sandbox', () => {
    expect(sandboxRefused(133, null, '')).toBe(true);
    expect(sandboxRefused(null, 'SIGTRAP', '')).toBe(true);
    expect(sandboxRefused(1, null, "GPU process isn't usable. Goodbye.")).toBe(true);
    expect(sandboxRefused(1, null, 'cannot open the page')).toBe(false);
  });
});

/** Whether this process may start one under `sandbox-exec` (not if it is inside one already). */
function canSandbox(): boolean {
  try {
    return Bun.spawnSync(['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true']).exitCode === 0;
  } catch {
    return false;
  }
}

const realChrome = chromePath(realToolDeps(process.env));
const CLI = join(import.meta.dir, '../../src/cli.ts');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 200"><rect width="100" height="60" fill="#0072b2"/><text x="10" y="120" font-size="18">owner</text></svg>';
const WIDGET = `<canvas id="c" width="340" height="200"></canvas><script>lectio.animate(t => { const g = document.getElementById('c').getContext('2d'); g.clearRect(0, 0, 340, 200); g.fillRect(t * 30, 80, 40, 40); }, {duration: 8});</script>`;

describe.skipIf(realChrome === null || process.platform !== 'darwin' || !canSandbox())('the real Chrome under sandbox-exec', () => {
  const run = (sandboxed: boolean, args: string[]) => {
    const command = [process.execPath, CLI, ...args, '--json'];
    const proc = Bun.spawnSync(sandboxed ? ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', ...command] : command, {env: {...process.env, CHROME_PATH: realChrome!}});
    return {code: proc.exitCode, json: JSON.parse(proc.stdout.toString() || '{}')};
  };

  test('figure check draws the picture both plainly and inside a sandbox, and says which', () => {
    const svg = join(dir, 'f.svg');
    writeFileSync(svg, SVG);
    const plain = run(false, ['figure', 'check', svg, '--out', join(dir, 'plain.png')]);
    expect(plain).toMatchObject({code: 0, json: {ok: true, chrome_sandbox: true}});
    const inside = run(true, ['figure', 'check', svg, '--out', join(dir, 'inside.png')]);
    expect(inside).toMatchObject({code: 0, json: {ok: true, chrome_sandbox: false, shown: {width: 340, height: 200}}});
  }, 60_000);

  test('widget check draws its frames inside a sandbox too', () => {
    const html = join(dir, 'w.html');
    writeFileSync(html, WIDGET);
    const inside = run(true, ['widget', 'check', html, '--kind', 'animation', '--frames', '0,4', '--out', join(dir, 'frames')]);
    expect(inside).toMatchObject({code: 0, json: {ok: true, errors: [], chrome_sandbox: false}});
    expect(inside.json.frames).toHaveLength(2);
  }, 60_000);
});
