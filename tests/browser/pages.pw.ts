/** Every page, in both themes, at every size: nothing cut off, nothing inaccessible, nothing complaining. */
import type {Page} from '@playwright/test';
import {PAGES} from './pages.ts';
import {expect, pageHolds, test} from './support.ts';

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

// Its own seed: the days it moves the clock on would change every picture of the shared one.
test('today with more reviews due than the day holds, holds', async ({lectio, signedIn: page}, testInfo) => {
  await lectio.seed('overloaded');
  await page.goto(`${lectio.url}/#/`);
  await expect(page.locator('.card', {hasText: 'Knots'})).toContainText('4 reviews today · 2 put off');
  await page.waitForTimeout(500);
  await pageHolds(page, testInfo, 'today-overloaded');
});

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
