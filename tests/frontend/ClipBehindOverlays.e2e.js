import { test, expect } from './fixtures.js';
import { testSetup, openCharacterChatFromList, setClipBehindOverlays, stackMismatches, chatBox } from './frontent-test-utils.js';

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
const LAYERS = '#sheld';

/** @param {import('@playwright/test').Page} page */
async function openAliceChat(page) {
    await openCharacterChatFromList(page, 'Alice');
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

test.describe('clip_behind_overlays', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1400, height: 900 });
        await loadApp(page);
        await openAliceChat(page);
    });

    test('clips #sheld under a popover and restores clipPath on hidePopover', async ({ page }) => {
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

    test('clips #sheld under the .commandMenu dropdown, then under .format-bar, neither of them registered', async ({ page }) => {
        await setClipBehindOverlays(page, true);
        await settle(page);
        const clip = () => page.locator('#sheld').evaluate(el => el.style.clipPath);
        const before = await clip();
        await page.locator('#options_button').click();
        await expect(page.locator('.commandMenu')).toBeVisible();
        await settle(page);
        expect(await stackMismatches(page, { layers: LAYERS, overlays: '.commandMenu' })).toEqual([]);
        expect(await clip()).not.toBe(before);
        await page.keyboard.press('Escape');
        await expect(page.locator('.commandMenu')).toBeHidden();
        await expect.poll(clip).toBe(before);

        // The menu takes focus, and the format bar shows only while the editor has it, so the two never show together.
        await chatBox(page).click();
        await page.keyboard.type('behind');
        await page.keyboard.press('ControlOrMeta+a');
        await expect(page.locator('.format-bar')).toBeVisible();
        await settle(page);
        expect(await stackMismatches(page, { layers: LAYERS, overlays: '.format-bar' })).toEqual([]);
        expect(await clip()).not.toBe(before);
    });

    test('sets no clipPath while off', async ({ page }) => {
        await setClipBehindOverlays(page, false);
        await page.locator('#leftNavDrawerIcon').click();
        await expect(page.locator('#left-nav-panel')).toHaveClass(/openDrawer/);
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
