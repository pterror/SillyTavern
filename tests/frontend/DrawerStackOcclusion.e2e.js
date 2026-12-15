import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, setStackedDrawers, setClipBehindOverlays, stackMismatches } from './frontent-test-utils.js';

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

/** @param {import('@playwright/test').Page} page */
async function openAliceChat(page) {
    await openCharacterManagementDrawer(page);
    await page.locator('.character_select', { hasText: 'Alice' }).first().click();
    await page.locator('#rightNavDrawerIcon').click();
    await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
}

const settle = (/** @type {import('@playwright/test').Page} */ page) => page.waitForTimeout(700);

for (const { layout, width, height } of [
    { layout: 'desktop', width: 1400, height: 900 },
    { layout: 'mobile', width: 450, height: 850 },
]) {
    test.describe(`${layout}`, () => {
        test.beforeEach(async ({ page }) => {
            await page.setViewportSize({ width, height });
            await loadApp(page);
            await setStackedDrawers(page, true);
            await setClipBehindOverlays(page, true);
            await openAliceChat(page);
        });

        test('shows each top-bar drawer only where nothing covers it', async ({ page }) => {
            test.setTimeout(90000);
            const drawers = await page.evaluate(() => [...document.querySelectorAll('#top-settings-holder > .drawer:has(> .drawer-toggle)')]
                .filter(el => el.checkVisibility()).map(el => el.id));
            const wrong = {};
            for (const id of drawers) {
                await page.locator(`#${id} > .drawer-toggle`).click();
                await settle(page);
                const mismatches = await stackMismatches(page);
                if (mismatches.length) wrong[id] = mismatches.slice(0, 3);
            }
            expect(wrong).toEqual({});
        });
    });
}

test.describe('desktop', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1400, height: 900 });
        await loadApp(page);
        await setStackedDrawers(page, true);
        await setClipBehindOverlays(page, true);
    });

    test('brings a zoomed avatar in front of a visible drawer', async ({ page }) => {
        await openAliceChat(page);
        await page.locator('#rightNavDrawerIcon').click();
        await settle(page);
        await expect(page.locator('#right-nav-panel')).toHaveClass(/galleryFullscreen/);
        await expect(page.locator('#right-nav-panel')).not.toHaveClass(/stackCovered/);
        await page.locator('#chat .mes[is_user="true"] .avatar img').first().evaluate(el => el.click());
        const zoom = page.locator('body > .zoomed_avatar.draggable');
        await expect(zoom).toBeVisible();
        await settle(page);
        const front = await zoom.evaluate(el => {
            const box = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
        });
        expect(front).toBe(true);
    });
});
