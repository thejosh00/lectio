/**
 * Headless Chrome, for looking at what the learner will see before it ships (M17's `figure
 * check`, and later `widget check`). Runs where the tutor runs, like `lectio tools`.
 *
 * The page is served from a throwaway server on 127.0.0.1, because Chrome won't load modules
 * from file://, and Chrome runs in a throwaway profile, never the user's. Pages here hold no
 * open connection, so `--virtual-time-budget` returns as soon as the page is idle.
 *
 * Chrome sandboxes its own helpers with Seatbelt on macOS, and a process already inside a
 * Seatbelt profile (the tutor under otto's sandbox) can't apply another, so Chrome's helpers die
 * at once (#11). When a launch dies like that it is tried once more with `--no-sandbox`, and
 * every launch after it in this process goes straight there; `LECTIO_CHROME_NO_SANDBOX=1` asks
 * for it from the start. Chrome's own sandbox is never turned off while it works. The pages are
 * lectio's own, served on 127.0.0.1, and Chrome still runs inside whatever sandbox the caller is in.
 *
 * An enforcing sandbox can also refuse the macOS service full Chrome registers with at start
 * (launchservicesd), and then it aborts with or without `--no-sandbox` (#14). chrome-headless-shell
 * doesn't need that service, so when full Chrome dies at start both ways, the launch goes to the
 * shell, and so does every later one in this process. Never downloaded from here.
 */
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {headlessShell, SHELL_NAME} from './tools.ts';

/** How long a page may take to settle, in virtual milliseconds. */
const BUDGET_MS = 8000;
/** After a page has loaded over the DevTools protocol, how long to let it draw. */
const SETTLE_MS = 600;

const BASE_FLAGS = ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check'];

/** Whether Chrome's own sandbox worked here: null until a launch has shown it. */
let ownSandbox: boolean | null = null;

/** What the checks report as `chrome_sandbox`: false once Chrome had to run without its own sandbox. */
export function chromeSandbox(): boolean | null {
  return process.env['LECTIO_CHROME_NO_SANDBOX'] === '1' ? false : ownSandbox;
}

/** chrome-headless-shell's path, once full Chrome has died at start with and without its sandbox. */
let shell: string | null = null;
/** Whether a one-shot launch has worked here, so a DevTools launch the same way will too. */
let launched = false;
/** The browser that last worked. */
let ran: string | null = null;

/** What the checks report as `chrome`: which browser ran, or null when none did. */
export function chromeRan(): 'chrome' | 'headless-shell' | null {
  if (ran === null) return null;
  return basename(ran) === SHELL_NAME ? 'headless-shell' : 'chrome';
}

/** Forget what the launches showed (for tests). */
export function resetChrome(): void {
  ownSandbox = null;
  shell = null;
  launched = false;
  ran = null;
}

const NO_SHELL = `${SHELL_NAME}, which can run where full Chrome can't, isn't installed: bunx playwright install chromium-headless-shell`;

const sandboxFlags = (): string[] => (chromeSandbox() === false ? ['--no-sandbox'] : []);

/** How Chrome dies when it can't apply its own sandbox: a signal, or 133 with "GPU process isn't usable". */
export const sandboxRefused = (code: number | null, signal: string | number | null, stderr: string): boolean =>
  signal !== null || code === 133 || /GPU process isn't usable|sandbox/i.test(stderr);

/** Serve `route` on 127.0.0.1 for as long as `use` runs; `route` returns undefined for a 404. */
export async function withPages<T>(route: (path: string, origin: string) => Response | undefined, use: (origin: string) => Promise<T>): Promise<T> {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: req => {
      const url = new URL(req.url);
      return route(url.pathname, url.origin) ?? new Response('not found', {status: 404});
    },
  });
  try {
    return await use(`http://127.0.0.1:${server.port}`);
  } finally {
    server.stop(true);
  }
}

async function chrome(path: string, flags: string[], url: string): Promise<string> {
  for (;;) {
    const browser = shell ?? path;
    const profile = mkdtempSync(join(tmpdir(), 'lectio-chrome-'));
    try {
      const proc = Bun.spawn([browser, ...BASE_FLAGS, ...sandboxFlags(), `--user-data-dir=${profile}`, `--virtual-time-budget=${BUDGET_MS}`, ...flags, url], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const code = await proc.exited;
      if (code === 0 && proc.signalCode === null) {
        if (ownSandbox === null) ownSandbox = true;
        launched = true;
        ran = browser;
        return out;
      }
      // Died before doing anything, the way Chrome does inside another sandbox: once more without its own.
      const diedAtStart = out === '' && sandboxRefused(code, proc.signalCode, err);
      if (diedAtStart && chromeSandbox() !== false) {
        ownSandbox = false;
        continue;
      }
      // And without its own too: full Chrome can't run here at all, but the shell may.
      const canUseShell = diedAtStart && basename(browser) !== SHELL_NAME;
      if (canUseShell) {
        shell = headlessShell(process.env);
        if (shell !== null) continue;
      }
      const last = err.trim().split('\n').filter(line => line.trim() !== '').at(-1);
      throw new Error(`Chrome exited with ${proc.exitCode ?? proc.signalCode}${last === undefined ? '' : `: ${last.slice(0, 300)}`}${canUseShell ? `. ${NO_SHELL}` : ''}`);
    } finally {
      rmSync(profile, {recursive: true, force: true});
    }
  }
}

/** The page's DOM once it has settled. */
export const dumpDom = (chromePath: string, url: string) => chrome(chromePath, ['--dump-dom'], url);

/** A PNG of the page's top `width` × `height` pixels. */
export async function screenshot(chromePath: string, url: string, png: string, size: {width: number; height: number}): Promise<void> {
  await chrome(chromePath, [`--screenshot=${png}`, `--window-size=${Math.ceil(size.width)},${Math.ceil(size.height)}`], url);
}

/** A page open in headless Chrome over the DevTools protocol, at a real viewport of any width. */
export interface Page {
  /** The value of an expression in the page, awaited. */
  eval(expression: string): Promise<unknown>;
  /** Save a PNG of the viewport. */
  png(path: string): Promise<void>;
}

/**
 * Open `url` at `size` (CSS pixels, at twice the density, like a phone), let it load and draw,
 * then hand it to `use`. A window can't be made narrower than about 500 px; a viewport can.
 * (Virtual time would make the moment exact, but a screenshot never comes back under it.)
 */
export async function inPage<T>(
  chromePath: string,
  url: string,
  size: {width: number; height: number},
  use: (page: Page) => Promise<T>,
  options: {cookies?: Array<{name: string; value: string}>} = {},
): Promise<T> {
  // Over DevTools, Chrome's own process starts even where its helpers can't, and the page just
  // never answers; so a one-shot launch finds out first how Chrome runs here, if it does at all.
  if (!launched) await chrome(chromePath, ['--dump-dom'], 'about:blank');
  const profile = mkdtempSync(join(tmpdir(), 'lectio-chrome-'));
  const proc = Bun.spawn([shell ?? chromePath, ...BASE_FLAGS, ...sandboxFlags(), '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  let socket: WebSocket | undefined;
  try {
    const port = await until(async () => (await Bun.file(join(profile, 'DevToolsActivePort')).text().catch(() => '')).split('\n')[0] || undefined);
    const target = await until(async () => ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{type: string; webSocketDebuggerUrl: string}>).find(t => t.type === 'page'));
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    socket = ws;
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', reject);
    });
    let id = 0;
    const replies = new Map<number, (message: {result?: any; error?: {message: string}}) => void>();
    const events = new Map<string, () => void>();
    ws.addEventListener('message', event => {
      const message = JSON.parse(String(event.data)) as {id?: number; method?: string; result?: unknown; error?: {message: string}};
      if (message.id !== undefined) replies.get(message.id)?.(message);
      if (message.method !== undefined) events.get(message.method)?.();
    });
    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((resolve, reject) => {
        const n = ++id;
        const timer = setTimeout(() => reject(new Error(`Chrome didn't answer ${method}`)), 20_000);
        replies.set(n, reply => {
          clearTimeout(timer);
          if (reply.error === undefined) resolve(reply.result);
          else reject(new Error(`${method}: ${reply.error.message}`));
        });
        ws.send(JSON.stringify({id: n, method, params}));
      });
    const loaded = new Promise<void>(resolve => {
      events.set('Page.loadEventFired', resolve);
      setTimeout(resolve, 15_000);
    });
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', {width: size.width, height: size.height, deviceScaleFactor: 2, mobile: true});
    for (const cookie of options.cookies ?? []) await send('Network.setCookie', {...cookie, url});
    await send('Page.navigate', {url});
    await loaded;
    // A moment for what runs on load to draw.
    await Bun.sleep(SETTLE_MS);
    return await use({
      eval: async expression => (await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})).result?.value,
      png: async path => {
        const shot = await send('Page.captureScreenshot', {format: 'png'});
        await Bun.write(path, Buffer.from(shot.data as string, 'base64'));
      },
    });
  } finally {
    socket?.close();
    proc.kill();
    await proc.exited;
    rmSync(profile, {recursive: true, force: true});
  }
}

/** Retry `get` every 50 ms, up to 10 s, until it gives a value. */
async function until<T>(get: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const value = await get().catch(() => undefined);
    if (value !== undefined) return value;
    await Bun.sleep(50);
  }
  throw new Error('Chrome did not start');
}
