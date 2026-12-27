/**
 * `lectio tools`: what the tutor can make on this machine (M16). Runs where the tutor runs,
 * not on the server: the tools that matter are the ones in its own environment. Looks each
 * tool up on the PATH (and Chrome at its usual macOS place); never installs anything.
 */
import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {mediaStatus, TOOLS, type MediaStatus} from '../core/media.ts';

const CHROME_APP = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export interface ToolDeps {
  which: (command: string) => string | null;
  exists: (path: string) => boolean;
  env: Record<string, string | undefined>;
}

export const realToolDeps = (env: Record<string, string | undefined>): ToolDeps => ({which: command => Bun.which(command), exists: path => existsSync(path), env});

/** Chrome's path on this machine: `CHROME_PATH`, the usual macOS place, or the PATH. */
export const chromePath = (deps: ToolDeps) => find('chrome', deps);

/** The small headless-only Chrome that Playwright installs. */
export const SHELL_NAME = 'chrome-headless-shell';

/**
 * The newest chrome-headless-shell Playwright has installed, or null. Playwright keeps it at
 * `<browsers>/chromium_headless_shell-<build>/chrome-headless-shell-<platform>/chrome-headless-shell`,
 * old builds beside new ones; `PLAYWRIGHT_BROWSERS_PATH` moves `<browsers>`, as it does for Playwright.
 */
export function headlessShell(env: Record<string, string | undefined>): string | null {
  const browsers = env['PLAYWRIGHT_BROWSERS_PATH'] || join(homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright');
  const builds = entries(browsers)
    .flatMap(name => {
      const build = /^chromium_headless_shell-(\d+)$/.exec(name)?.[1];
      return build === undefined ? [] : [{name, build: Number(build)}];
    })
    .sort((a, b) => b.build - a.build);
  for (const {name} of builds) {
    for (const platform of entries(join(browsers, name))) {
      const path = join(browsers, name, platform, SHELL_NAME);
      if (platform.startsWith(`${SHELL_NAME}-`) && existsSync(path)) return path;
    }
  }
  return null;
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function find(name: string, deps: ToolDeps): string | null {
  if (name === 'chrome') {
    const configured = deps.env['CHROME_PATH'];
    if (configured !== undefined && deps.exists(configured)) return configured;
    if (deps.exists(CHROME_APP)) return CHROME_APP;
    for (const command of ['google-chrome', 'chromium', 'chromium-browser']) {
      const path = deps.which(command);
      if (path !== null) return path;
    }
    return null;
  }
  return deps.which(name);
}

export interface ToolsReport {
  tools: Array<{name: string; what: string; found: boolean; path: string | null}>;
  media: MediaStatus[];
}

export function toolsReport(deps: ToolDeps): ToolsReport {
  const tools = TOOLS.map(tool => {
    const path = find(tool.name, deps);
    return {name: tool.name, what: tool.what, found: path !== null, path};
  });
  return {tools, media: mediaStatus(new Set(tools.filter(t => t.found).map(t => t.name)))};
}

export function toolsText(report: ToolsReport): string[] {
  return [
    'tools on this machine:',
    ...report.tools.map(t => `  ${t.found ? '✓' : '·'} ${t.name.padEnd(8)} ${t.what}`),
    '',
    'media types, cheapest first:',
    ...report.media.map(m => {
      const where = m.lectio === 'available' ? 'in lectio' : m.lectio === 'planned' ? `planned for ${m.milestone}` : 'not in lectio yet';
      const tools = m.missing.length === 0 ? '' : `; needs ${m.missing.map(g => g.join(' or ')).join(' and ')}`;
      return `  ${m.ready ? '✓' : '·'} ${m.type.padEnd(8)} ${where}${tools}`;
    }),
  ];
}
