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

const settle = (/** @type {import('@playwright/test').Page} */ page) => page.waitForTimeout(700);

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} overlay
 * @param {string} under
 */
async function expectOccludes(page, overlay, under) {
    await settle(page);
    await expect(page.locator(under)).toHaveAttribute('data-stack-cut', 'true');
    expect(await stackMismatches(page, { overlays: overlay })).toEqual([]);
}

test.describe('stacked drawers', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1400, height: 900 });
        await loadApp(page);
        await setStackedDrawers(page, true);
        await setClipBehindOverlays(page, true);
        await openCharacterManagementDrawer(page);
        await page.locator('.character_select', { hasText: 'Alice' }).first().click();
        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
    });

    test('cuts character info under the talkativeness popover', async ({ page }) => {
        await page.locator('#talkativeness_button').click();
        await expect(page.locator('#talkativeness_div')).toBeVisible();
        await expectOccludes(page, '#talkativeness_div', '#char-info-panel');
    });

    test('cuts character management under the search pill and view pickers', async ({ page }) => {
        await page.locator('#rightNavDrawerIcon').click();
        if (!(await page.locator('#character_search_bar').isVisible())) await page.locator('#rm_button_search').click();
        await page.locator('#character_search_bar').pressSequentially('name:bob ');
        await page.locator('#character_search_pills .search_pill[data-field] .search_pill_label').click();
        await expect(page.locator('.view_pill_popover')).toBeVisible();
        await expectOccludes(page, '.view_pill_popover', '#right-nav-panel');

        await page.keyboard.press('Escape');
        await expect(page.locator('.view_pill_popover')).toHaveCount(0);
        await page.locator('#character_view_picker').click();
        await expect(page.locator('.view_picker_popover')).toBeVisible();
        await expectOccludes(page, '.view_picker_popover', '#right-nav-panel');
    });

    test('covers the whole screen with the loading overlay', async ({ page }) => {
        await page.evaluate(async () => {
            const { loader } = await import('/scripts/action-loader.js');
            window['__stackTestLoader'] = loader.show({ toastMode: loader.ToastMode.NONE });
        });
        const dialog = page.locator('dialog.popup[open]:has(#loader)');
        await expect(dialog).toBeVisible();
        expect(await dialog.evaluate(el => {
            const box = el.getBoundingClientRect();
            return [box.left, box.top, box.width, box.height];
        })).toEqual([0, 0, 1400, 900]);
        await page.evaluate(() => window['__stackTestLoader'].hide());
    });
});
