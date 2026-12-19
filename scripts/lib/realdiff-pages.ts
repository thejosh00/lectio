/**
 * realdiff's pages: every page tests/browser/pages.ts lists, for every subject, lesson and quiz id,
 * screenshotted on each side by one chromium run from realdiff itself (not inside the sandbox), desktop
 * size, light scheme, the page clock fixed and Math.random seeded. Compared with Playwright's own
 * comparator, as the looks snapshots are. PNGs stay in `<out>/detail/pages/`.
 */
import {chromium, type Browser} from '@playwright/test';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {PAGES, type Seeded} from '../../tests/browser/pages.ts';

type Comparator = (actual: Buffer, expected: Buffer, options?: object) => null | {errorMessage: string; diff?: Buffer};
// Playwright's own comparator, the one toHaveScreenshot uses; internal, so typed here.
const {utils} = require('playwright-core/lib/coreBundle') as {utils: {getComparator(mimeType: string): Comparator}};
const compare = utils.getComparator('image/png');

const SENTINEL = {subject: '\u0001subject', lesson: '\u0001lesson', quiz: '\u0001quiz'};

/** [template, hash] for every page and id: `#/lesson/:id` once per lesson. */
export function pageHashes(ids: Record<string, string[]>): Array<[string, string]> {
  const pool: Record<keyof Seeded, string[]> = {subject: ids['subjects'] ?? [], lesson: ids['lessons'] ?? [], quiz: ids['quizzes'] ?? []};
  return PAGES.flatMap(([, route]) => {
    const probe = route(SENTINEL);
    const key = (Object.keys(SENTINEL) as Array<keyof Seeded>).find(k => probe.includes(SENTINEL[k]));
    if (key === undefined) return [[probe, probe] as [string, string]];
    const template = probe.replace(SENTINEL[key], ':id');
    return pool[key].map(id => [template, route({...SENTINEL, [key]: id} as Seeded)] as [string, string]);
  });
}

interface Target {
  url: string;
  token: string;
}

/** Seeded Math.random in the page: quiz choices shuffle with it. */
const SEED_RANDOM = () => {
  let state = 0x2545f491;
  Math.random = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
};

async function shoot(browser: Browser, side: Target, hash: string, now: string): Promise<Buffer> {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}, colorScheme: 'light', reducedMotion: 'reduce'});
  try {
    await context.addInitScript(SEED_RANDOM);
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(now));
    await page.goto(`${side.url}/?token=${side.token}`);
    await page.locator('.tabs-top, .tabs-bottom').first().waitFor({state: 'attached'});
    await page.goto(`${side.url}/${hash}`);
    await page.locator('main.content > *').first().waitFor();
    await page.locator('main.content .loading').waitFor({state: 'detached'}).catch(() => undefined);
    // As toHaveScreenshot does: shoot until two in a row match, so a late render isn't taken for a difference.
    let last = await page.screenshot({fullPage: true, animations: 'disabled'});
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(250);
      const next = await page.screenshot({fullPage: true, animations: 'disabled'});
      if (compare(next, last) === null) return next;
      last = next;
    }
    return last;
  } finally {
    await context.close();
  }
}

export interface PageCounts {
  compared: number;
  noise: number;
  identical: number;
  differs: number;
  byTemplate: Map<string, number>;
  noiseByTemplate: Map<string, number>;
}

export async function comparePages(sides: {a: Target; b: Target; head: Target}, ids: Record<string, string[]>, now: string, out: string): Promise<PageCounts> {
  const dir = join(out, 'detail', 'pages');
  mkdirSync(dir, {recursive: true});
  const same = (x: Buffer, y: Buffer) => compare(x, y) === null;
  const counts: PageCounts = {compared: 0, noise: 0, identical: 0, differs: 0, byTemplate: new Map(), noiseByTemplate: new Map()};
  const browser = await chromium.launch();
  try {
    for (const [template, hash] of pageHashes(ids)) {
      const a = await shoot(browser, sides.a, hash, now);
      const b = sides.b === sides.a ? a : await shoot(browser, sides.b, hash, now);
      const h = await shoot(browser, sides.head, hash, now);
      counts.compared++;
      const name = hash.replace(/[^A-Za-z0-9._-]+/g, '_') || 'today';
      if (!same(a, b)) {
        counts.noise++;
        counts.noiseByTemplate.set(template, (counts.noiseByTemplate.get(template) ?? 0) + 1);
        continue;
      }
      const result = compare(h, a);
      if (result === null) {
        counts.identical++;
        continue;
      }
      counts.differs++;
      counts.byTemplate.set(template, (counts.byTemplate.get(template) ?? 0) + 1);
      writeFileSync(join(dir, `${name}.before.png`), a);
      writeFileSync(join(dir, `${name}.after.png`), h);
      if (result.diff !== undefined) writeFileSync(join(dir, `${name}.diff.png`), result.diff);
    }
  } finally {
    await browser.close();
  }
  return counts;
}
