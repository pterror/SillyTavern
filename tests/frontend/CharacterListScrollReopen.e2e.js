import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage, setStackedDrawers } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const CHARACTER_COUNT = 24;
const SCROLLED_TO = 300;

/** @param {import('@playwright/test').Page} page */
async function awaitAppReady(page) {
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/** @param {import('@playwright/test').Page} page */
const listScrollTop = page => page.locator('.page-tab[data-page="characters"]:not([hidden]) .characters-page-rows')
    .evaluate(el => el.scrollTop);

for (const { layout, width, height } of [
    { layout: 'desktop', width: 1400, height: 500 },
    { layout: 'mobile', width: 450, height: 600 },
]) {
    for (const stacked of [false, true]) {
        test(`${layout}, stacked drawers ${stacked ? 'on' : 'off'}: keeps the list scroll position when its page is shown again`, async ({ page }) => {
            await page.setViewportSize({ width, height });
            await testSetup.awaitST({ page });
            await awaitAppReady(page);
            await page.evaluate(async ({ count, prefix }) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders({ omitContentType: true });
                for (let i = 0; i < count; i++) {
                    const form = new FormData();
                    form.set('ch_name', `${prefix} ${String(i).padStart(2, '0')}`);
                    const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
                    if (!response.ok) throw new Error(`create failed: ${response.status}`);
                }
            }, { count: CHARACTER_COUNT, prefix: 'Scroll' });
            await page.reload();
            await awaitAppReady(page);
            if (stacked) await setStackedDrawers(page, true);
            await openCharactersPage(page);
            await expect.poll(() => page.locator('.characters-page-rows .character_select').count()).toBeGreaterThan(CHARACTER_COUNT);
            await page.waitForTimeout(500);

            await page.locator('.characters-page-rows').evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
            expect(await listScrollTop(page)).toBe(SCROLLED_TO);

            const rows = page.locator('.page-tab[data-page="characters"]:not([hidden]) .characters-page-rows');
            await page.locator('#rail [data-command="page.open.characters"]').click();
            await expect(rows).toBeHidden();
            await page.locator('#rail [data-command="page.open.characters"]').click();
            await expect(rows).toBeVisible();
            await page.waitForTimeout(1000);
            expect(Math.abs(await listScrollTop(page) - SCROLLED_TO)).toBeLessThanOrEqual(8);
        });
    }
}
