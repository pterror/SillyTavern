import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, setStackedDrawers } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @param {import('@playwright/test').Page} page */
async function loadApp(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @returns {Promise<number>}
 */
function pointsHitting(page, id) {
    return page.evaluate((id) => {
        const layer = document.getElementById(id);
        let hits = 0;
        for (let x = 5; x < innerWidth; x += 20) {
            for (let y = 40; y < innerHeight; y += 20) {
                if (layer.contains(document.elementFromPoint(x, y))) hits++;
            }
        }
        return hits;
    }, id);
}

for (const { layout, width, height } of [
    { layout: 'desktop', width: 1400, height: 900 },
    { layout: 'mobile', width: 450, height: 850 },
]) {
    test.describe(`${layout}`, () => {
        test.beforeEach(async ({ page }) => {
            await page.setViewportSize({ width, height });
            await loadApp(page);
            await setStackedDrawers(page, true);
        });

        test('hides character management on picking a character', async ({ page }) => {
            await openCharacterManagementDrawer(page);
            await page.locator('#rm_print_characters_block .character_select').first().click();
            await expect(page.locator('#chatDrawerIcon')).toHaveClass(/stackFront/);
            await page.waitForTimeout(600);
            expect(await pointsHitting(page, 'right-nav-panel')).toBe(0);

            await page.locator('#rightNavDrawerIcon').click();
            await page.locator('#chatDrawerIcon').click();
            await page.waitForTimeout(600);
            expect(await pointsHitting(page, 'right-nav-panel')).toBe(0);
        });

    });
}
