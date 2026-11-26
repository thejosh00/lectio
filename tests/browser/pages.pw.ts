/** Every page, in both themes, at every size: nothing cut off, nothing inaccessible, nothing complaining. */
import type {Page} from '@playwright/test';
import {expect, pageHolds, test} from './support.ts';

const PAGES: Array<[string, (seeded: {subject: string; lesson: string; quiz: string}) => string]> = [
  ['today', () => '#/'],
  ['subjects', () => '#/subjects'],
  ['new-subject', () => '#/subjects/new'],
  ['subject', s => `#/subject/${s.subject}`],
  ['progress', () => '#/progress'],
  ['library', () => '#/library'],
  ['tutor', () => '#/tutor'],
  ['improvements', () => '#/improvements'],
  ['lesson', s => `#/lesson/${s.lesson}`],
  // A quiz's questions get the same checks, one by one, in flows.pw.ts.
  ['quiz-not-yet', s => `#/quiz/${s.quiz}`],
];

for (const colorScheme of ['dark', 'light'] as const) {
  test.describe(colorScheme, () => {
    test.use({colorScheme});
    for (const [name, route] of PAGES) {
      test(`${name} holds`, async ({lectio, signedIn: page}, testInfo) => {
        const seeded = await lectio.seed('everything');
        await page.goto(`${lectio.url}/${route(seeded)}`);
        await page.locator('main.content > *').first().waitFor();
        await page.waitForTimeout(500);
        // A widget's document is the tutor's own, in a sandbox; what surrounds it is ours.
        await pageHolds(page, testInfo, `${name}-${colorScheme}`, {axeExclude: ['iframe']});
      });
    }
    test('an empty first day holds', async ({lectio, signedIn: page}, testInfo) => {
      await lectio.seed('empty');
      await page.goto(`${lectio.url}/#/`);
      await page.getByRole('heading', {name: 'What do you want to learn?'}).waitFor();
      await pageHolds(page, testInfo, `first-day-${colorScheme}`);
    });
  });
}

/** The page has drawn and its loads have landed: a reload before then cancels them, and WebKit reports that as an error. */
async function settled(page: Page) {
  await page.locator('main.content > *').first().waitFor();
  await expect(page.locator('main.content .loading')).toHaveCount(0);
  await page.waitForTimeout(300);
}

test('a stale backup is said on every page, and only while it is stale', async ({lectio, signedIn: page}, testInfo) => {
  await lectio.seed('lesson');
  const banner = page.locator('.backup-warning');
  // No backup yet on a server that has just started: nothing to say.
  await page.goto(`${lectio.url}/#/`);
  await settled(page);
  await expect(banner).toHaveCount(0);

  // The newest daily backup was written 40 hours before the clock (2026-09-10T23:00Z).
  await lectio.seed('staleBackup');
  for (const hash of ['#/', '#/subjects', '#/progress', '#/library', '#/tutor', '#/improvements']) {
    await page.goto(`${lectio.url}/${hash}`);
    await settled(page);
    await page.reload();
    await expect(banner, hash).toHaveText(/^No backup since Sep 1[01], 2026 — see serve\.log$/);
    // Between the header and the page, not inside either.
    await expect(page.locator('header.topbar + .backup-warning + main.content'), hash).toBeVisible();
  }
  await page.goto(`${lectio.url}/#/`);
  await settled(page);
  await page.reload();
  await expect(banner).toBeVisible();
  await settled(page);
  await pageHolds(page, testInfo, 'stale-backup', {axeExclude: ['iframe']});
});
