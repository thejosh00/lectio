/**
 * #11: headless Chrome inside someone else's sandbox. Chrome can't apply its own Seatbelt
 * profile inside another, so its helpers die at once; a launch that dies like that is tried
 * once more with `--no-sandbox`, and the checks say so in `chrome_sandbox`. Chrome's own
 * sandbox is never turned off while it works.
 *
 * #14: an enforcing sandbox can stop full Chrome from starting at all, with or without the flag;
 * then the launch, and every later one, goes to chrome-headless-shell.
 *
 * A fake Chrome (a shell script) plays each case; the real one, under `sandbox-exec`, is below.
 */
import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromeRan, chromeSandbox, dumpDom, inPage, resetChrome, sandboxRefused} from '../../src/local/chrome.ts';
import {figureCheck} from '../../src/local/figure.ts';
import {chromePath, headlessShell, realToolDeps} from '../../src/local/tools.ts';

const PLAYWRIGHT = process.env['PLAYWRIGHT_BROWSERS_PATH'];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lectio-fake-chrome-'));
  resetChrome();
  delete process.env['LECTIO_CHROME_NO_SANDBOX'];
  // Never this machine's real shell: a test that wants one installs a fake.
  process.env['PLAYWRIGHT_BROWSERS_PATH'] = join(dir, 'browsers');
});
afterEach(() => {
  rmSync(dir, {recursive: true, force: true});
  resetChrome();
  delete process.env['LECTIO_CHROME_NO_SANDBOX'];
  if (PLAYWRIGHT === undefined) delete process.env['PLAYWRIGHT_BROWSERS_PATH'];
  else process.env['PLAYWRIGHT_BROWSERS_PATH'] = PLAYWRIGHT;
});

/** A fake Chrome that logs each launch's flags, then runs `body` (sh, with $* the flags). */
function fake(body: string, path = join(dir, 'chrome')): {path: string; launches: () => string[]} {
  const log = `${path}.launches`;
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

/** A fake chrome-headless-shell where Playwright would install that build. */
function fakeShell(build: number, body: string) {
  const at = join(dir, 'browsers', `chromium_headless_shell-${build}`, 'chrome-headless-shell-mac-arm64');
  mkdirSync(at, {recursive: true});
  return fake(body, join(at, 'chrome-headless-shell'));
}

/** Like full Chrome where launchservicesd is refused: aborts whatever its flags. */
const ABORTS = 'kill -ABRT $$';

describe('full Chrome that dies at start with and without its sandbox', () => {
  test('gives way to chrome-headless-shell, for this launch and every later one', async () => {
    const chrome = fake(ABORTS);
    const shell = fakeShell(1254, `echo '<p>shell</p>'`);
    expect(await dumpDom(chrome.path, 'http://127.0.0.1:1/')).toBe('<p>shell</p>\n');
    expect(await dumpDom(chrome.path, 'http://127.0.0.1:1/')).toBe('<p>shell</p>\n');
    expect(chrome.launches().map(l => l.includes('--no-sandbox'))).toEqual([false, true]);
    expect(shell.launches().map(l => l.includes('--no-sandbox'))).toEqual([true, true]);
    expect(chromeRan()).toBe('headless-shell');
    expect(chromeSandbox()).toBe(false);
  });

  test('with LECTIO_CHROME_NO_SANDBOX=1 it dies once, then the shell', async () => {
    process.env['LECTIO_CHROME_NO_SANDBOX'] = '1';
    const chrome = fake(ABORTS);
    fakeShell(1254, 'echo ok');
    expect(await dumpDom(chrome.path, 'http://127.0.0.1:1/')).toBe('ok\n');
    expect(chrome.launches()).toHaveLength(1);
  });

  test('a DevTools launch finds out first, LECTIO_CHROME_NO_SANDBOX=1 or not', async () => {
    for (const asked of [undefined, '1']) {
      resetChrome();
      if (asked !== undefined) process.env['LECTIO_CHROME_NO_SANDBOX'] = asked;
      const chrome = fake(ABORTS);
      // No shell: it says so at once, instead of waiting for a page that never comes.
      await expect(inPage(chrome.path, 'http://127.0.0.1:1/', {width: 358, height: 300}, async () => 'drawn')).rejects.toThrow('chrome-headless-shell');
      expect(chrome.launches().every(l => l.includes('--dump-dom'))).toBe(true);
    }
  });

  test('without the shell, the error names it and how to get it', async () => {
    const chrome = fake(ABORTS);
    const failed = dumpDom(chrome.path, 'http://127.0.0.1:1/');
    await expect(failed).rejects.toThrow(/^Chrome exited with SIGABRT\. chrome-headless-shell, .* isn't installed: bunx playwright install chromium-headless-shell$/);
    expect(chromeRan()).toBe(null);
  });

  test('a shell that dies too is the end of it', async () => {
    const chrome = fake(ABORTS);
    const shell = fakeShell(1254, ABORTS);
    await expect(dumpDom(chrome.path, 'http://127.0.0.1:1/')).rejects.toThrow(/^Chrome exited with SIGABRT$/);
    expect(shell.launches()).toHaveLength(1);
  });

  test('the shell is not used while full Chrome works, or fails in another way', async () => {
    const shell = fakeShell(1254, 'echo shell');
    expect(await dumpDom(fake(INSIDE_A_SANDBOX).path, 'http://127.0.0.1:1/')).toBe('<p>drawn</p>\n');
    expect(chromeRan()).toBe('chrome');
    await expect(dumpDom(fake(`echo 'cannot open the page' >&2; exit 1`).path, 'http://127.0.0.1:1/')).rejects.toThrow(/^Chrome exited with 1: cannot open the page$/);
    expect(shell.launches()).toHaveLength(0);
  });

  test('the highest build is picked, as a number, among those that are really there', () => {
    const env = {PLAYWRIGHT_BROWSERS_PATH: join(dir, 'browsers')};
    expect(headlessShell(env)).toBe(null);
    fakeShell(999, 'true');
    const newest = fakeShell(1254, 'true');
    fakeShell(1234, 'true');
    mkdirSync(join(dir, 'browsers', 'chromium_headless_shell-1300'));
    mkdirSync(join(dir, 'browsers', 'chromium-1400'));
    expect(headlessShell(env)).toBe(newest.path);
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
const realShell = headlessShell(process.env);
const CLI = join(import.meta.dir, '../../src/cli.ts');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 200"><rect width="100" height="60" fill="#0072b2"/><text x="10" y="120" font-size="18">owner</text></svg>';
const WIDGET = `<canvas id="c" width="340" height="200"></canvas><script>lectio.animate(t => { const g = document.getElementById('c').getContext('2d'); g.clearRect(0, 0, 340, 200); g.fillRect(t * 30, 80, 40, 40); }, {duration: 8});</script>`;

describe.skipIf(realChrome === null || process.platform !== 'darwin' || !canSandbox())('the real Chrome under sandbox-exec', () => {
  const run = (sandboxed: boolean, args: string[], profile = '(version 1)(allow default)', extra: Record<string, string> = {}) => {
    const command = [process.execPath, CLI, ...args, '--json'];
    const env: Record<string, string | undefined> = {...process.env, CHROME_PATH: realChrome!, PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT, ...extra};
    const proc = Bun.spawnSync(sandboxed ? ['/usr/bin/sandbox-exec', '-p', profile, ...command] : command, {env});
    return {code: proc.exitCode, stderr: proc.stderr.toString(), json: JSON.parse(proc.stdout.toString() || '{}')};
  };

  test('figure check draws the picture both plainly and inside a sandbox, and says which', () => {
    const svg = join(dir, 'f.svg');
    writeFileSync(svg, SVG);
    const plain = run(false, ['figure', 'check', svg, '--out', join(dir, 'plain.png')]);
    expect(plain).toMatchObject({code: 0, json: {ok: true, chrome: 'chrome', chrome_sandbox: true}});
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

  // What otto's enforcing profile refuses, and full Chrome can't start without.
  const NO_LAUNCH_SERVICES = '(version 1)(allow default)(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))';

  test.skipIf(realShell === null).each<Record<string, string>>([{}, {LECTIO_CHROME_NO_SANDBOX: '1'}])('where launchservicesd is refused, both checks draw with the shell (%o)', extra => {
    const svg = join(dir, 'f.svg');
    const html = join(dir, 'w.html');
    writeFileSync(svg, SVG);
    writeFileSync(html, WIDGET);
    const figure = run(true, ['figure', 'check', svg, '--out', join(dir, 'f.png')], NO_LAUNCH_SERVICES, extra);
    expect(figure).toMatchObject({code: 0, json: {ok: true, chrome: 'headless-shell', chrome_sandbox: false, shown: {width: 340, height: 200}}});
    const widget = run(true, ['widget', 'check', html, '--kind', 'animation', '--frames', '0,4', '--out', join(dir, 'frames')], NO_LAUNCH_SERVICES, extra);
    expect(widget).toMatchObject({code: 0, json: {ok: true, errors: [], chrome: 'headless-shell', chrome_sandbox: false}});
    expect(widget.json.frames).toHaveLength(2);
  }, 60_000);
});

/**
 * #17: a photo is decoded on another thread, which the virtual clock doesn't wait for, and the
 * shell is quick enough to be read before that is done. An SVG is drawn on the main thread.
 */
describe.skipIf(realShell === null)('a photo, checked again and again with the real shell', () => {
  test.each(['photo.png', 'photo.jpg'])('%s is drawn every time, and the same every time', async name => {
    const data = await Bun.file(join(import.meta.dir, '../fixtures', name)).bytes();
    const pictures = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const out = join(dir, `${i}.png`);
      expect(await figureCheck(data, {chrome: realShell, out})).toMatchObject({ok: true, kind: 'raster', error: null, shown: {width: 340, height: 255}});
      pictures.add(Bun.hash(await Bun.file(out).bytes()).toString());
    }
    expect(pictures.size).toBe(1);
  }, 60_000);

  test('one that cannot be decoded still says so', async () => {
    const data = (await Bun.file(join(import.meta.dir, '../fixtures/photo.png')).bytes()).slice(0, 40);
    expect(await figureCheck(data, {chrome: realShell, out: join(dir, 'bad.png')})).toMatchObject({ok: false, png: null, error: "couldn't be drawn: The source image cannot be decoded."});
  }, 60_000);
});
