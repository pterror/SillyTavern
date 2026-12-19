import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function markAppReady(page) {
    await page.evaluate(() => {
        // @ts-ignore
        const ctx = stTest.context();
        ctx.eventSource.once(ctx.eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
}

/** @param {import('@playwright/test').Page} page */
const isAppReady = page => page.evaluate(() => window['__appReady'] === true);

/** @param {import('@playwright/test').Page} page */
const syncFailedToast = page => page.locator('#toast-container .toast-title', { hasText: 'Character sync failed' });

test.describe('boot with failing /api/characters/changes', () => {
    test('reaches APP_READY and shows the Character sync failed toast when the request never responds', async ({ page }) => {
        await page.clock.install();
        await page.route('**/api/characters/changes', () => {});
        await testSetup.awaitST({ page });
        await markAppReady(page);

        await expect.poll(async () => {
            await page.clock.runFor(60000);
            return isAppReady(page);
        }, { timeout: 20000 }).toBe(true);
        await expect(syncFailedToast(page)).toBeVisible();
    });
});
