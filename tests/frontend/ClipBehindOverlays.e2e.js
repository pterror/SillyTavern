import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, setClipBehindOverlays, setStackedDrawers, stackMismatches } from './frontent-test-utils.js';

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

const settle = (/** @type {import('@playwright/test').Page} */ page) => page.waitForTimeout(700);
const LAYERS = '#sheld, .drawer-content, #movingDivs > *, body > .draggable';

/** @param {import('@playwright/test').Page} page */
async function openAliceChat(page) {
    await openCharacterManagementDrawer(page);
    await page.locator('.character_select', { hasText: 'Alice' }).first().click();
    if (await page.locator('#right-nav-panel').evaluate(el => el.classList.contains('openDrawer'))) {
        await page.locator('#rightNavDrawerIcon').click();
    }
    await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
}

/** @param {import('@playwright/test').Page} page */
async function openAPopoverOverTheChat(page) {
    await page.evaluate(() => {
        const box = document.getElementById('sheld').getBoundingClientRect();
        const popover = document.createElement('div');
        popover.id = 'clipTestPopover';
        popover.popover = 'manual';
        popover.style.cssText = `margin:0;inset:auto;left:${box.left + 20}px;top:${box.top + 60}px;width:200px;height:120px;background:rgba(0,0,0,0.1);border:0;padding:0`;
        document.body.append(popover);
        popover.showPopover();
    });
}

for (const stacked of [false, true]) {
    test.describe(`${stacked ? 'stacked' : 'default'} drawers`, () => {
        test.beforeEach(async ({ page }) => {
            await page.setViewportSize({ width: 1400, height: 900 });
            await loadApp(page);
            await setStackedDrawers(page, stacked);
            await openAliceChat(page);
        });

        test('shows the chat and each top-bar drawer only where nothing covers it', async ({ page }) => {
            test.setTimeout(90000);
            await setClipBehindOverlays(page, true);
            const drawers = await page.evaluate(() => [...document.querySelectorAll('#top-settings-holder > .drawer:has(> .drawer-toggle)')]
                .filter(el => el.checkVisibility()).map(el => el.id));
            const wrong = {};
            for (const id of drawers) {
                await page.locator(`#${id} > .drawer-toggle`).click();
                await settle(page);
                const mismatches = await stackMismatches(page, { layers: LAYERS });
                if (mismatches.length) wrong[id] = mismatches.slice(0, 3);
            }
            expect(wrong).toEqual({});
        });

        test('cuts the chat under a popover, and puts it back when the popover closes', async ({ page }) => {
            await setClipBehindOverlays(page, true);
            await settle(page);
            const clip = () => page.locator('#sheld').evaluate(el => el.style.clipPath);
            const before = await clip();
            await openAPopoverOverTheChat(page);
            await settle(page);
            expect(await stackMismatches(page, { layers: LAYERS, overlays: '#clipTestPopover' })).toEqual([]);
            expect(await clip()).not.toBe(before);
            await page.evaluate(() => document.getElementById('clipTestPopover').hidePopover());
            await expect.poll(clip).toBe(before);
        });

        test('cuts nothing with clipping off', async ({ page }) => {
            await setClipBehindOverlays(page, false);
            await page.locator('#rightNavDrawerIcon').click();
            await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);
            await openAPopoverOverTheChat(page);
            await settle(page);
            expect(await page.evaluate(() => [...document.querySelectorAll('#sheld, .drawer-content')]
                .filter(el => el instanceof HTMLElement && el.style.clipPath).map(el => el.id))).toEqual([]);

            await setClipBehindOverlays(page, true);
            await expect.poll(() => page.locator('#sheld').evaluate(el => el.style.clipPath)).not.toBe('');
            await setClipBehindOverlays(page, false);
            await expect.poll(() => page.locator('#sheld').evaluate(el => el.style.clipPath)).toBe('');
        });
    });
}
