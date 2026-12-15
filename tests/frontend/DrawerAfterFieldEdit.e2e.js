import { test, expect } from './fixtures.js';
import { testSetup, setStackedDrawers, setClipBehindOverlays } from './frontent-test-utils.js';

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openNewCharacter(page) {
    const avatar = await page.evaluate(async (name) => {
        const context = window['stTest'].context();
        const form = new FormData();
        form.set('ch_name', name);
        form.set('description', 'A description.');
        form.set('first_mes', 'Hello there.');
        const response = await fetch('/api/characters/create', { method: 'POST', headers: context.getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, 'EditEnded');
    await page.locator('#charInfoDrawerIcon').click();
    await page.evaluate(async (avatar) => {
        await window['stTest'].context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
    // Showing the chat closes the management panel, once the chat tab is shown (`showMainArea`)
    await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
    await expect(page.locator('#char-info-panel')).toHaveClass(/openDrawer/);
}

/** @param {import('@playwright/test').Locator} layer */
const isCut = layer => layer.evaluate(el => el.dataset.stackCut === 'true');

test.describe('stacked drawers after a field edit', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('brings character management over info after a confirmed edit (DR12)', async ({ page }) => {
        await setStackedDrawers(page, true);
        await setClipBehindOverlays(page, true);
        await openNewCharacter(page);
        const info = page.locator('#char-info-panel');
        const panel = page.locator('.char_info_tab_panel', { has: page.locator('#description_textarea') });
        await page.locator('#charInfoTabs .tab-title', { has: page.locator('input[value="description"]') }).click();
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await expect(panel).toHaveClass(/\bfield_editing\b/);
        await page.keyboard.type('More. ');
        await page.locator('.field_edit_done[data-for="description_textarea"]').click();
        await expect(panel).not.toHaveClass(/\bfield_editing\b/);

        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);
        await expect.poll(() => isCut(info)).toBe(true);
        expect(await isCut(page.locator('#right-nav-panel'))).toBe(false);
    });

    test('brings character management over info while a confirmed edit saves (DR12)', async ({ page }) => {
        await setStackedDrawers(page, true);
        await setClipBehindOverlays(page, true);
        await openNewCharacter(page);
        const info = page.locator('#char-info-panel');
        const panel = page.locator('.char_info_tab_panel', { has: page.locator('#description_textarea') });
        await page.locator('#charInfoTabs .tab-title', { has: page.locator('input[value="description"]') }).click();
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await expect(panel).toHaveClass(/\bfield_editing\b/);
        await page.keyboard.type('More. ');

        /** @type {() => void} */
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        await page.route('**/api/characters/merge-attributes', async (route) => {
            await held;
            await route.continue();
        });
        const saved = page.waitForResponse(response => response.url().endsWith('/api/characters/merge-attributes'));
        await page.locator('.field_edit_done[data-for="description_textarea"]').click();

        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);
        release();
        await saved;
        await expect(panel).not.toHaveClass(/\bfield_editing\b/);
        await expect.poll(() => isCut(info)).toBe(true);
        expect(await isCut(page.locator('#right-nav-panel'))).toBe(false);
    });

    test('keeps character management closed while a field is being edited', async ({ page }) => {
        await setStackedDrawers(page, true);
        await openNewCharacter(page);
        const panel = page.locator('.char_info_tab_panel', { has: page.locator('#description_textarea') });
        await page.locator('#charInfoTabs .tab-title', { has: page.locator('input[value="description"]') }).click();
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await expect(panel).toHaveClass(/\bfield_editing\b/);

        await page.locator('#rightNavDrawerIcon').click();
        await expect(panel).toHaveClass(/\bfield_edit_attention\b/);
        await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
        await expect(panel).toHaveClass(/\bfield_editing\b/);
    });

    test('closes character management on its icon during a field edit', async ({ page }) => {
        await setStackedDrawers(page, true);
        await openNewCharacter(page);
        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);
        const panel = page.locator('.char_info_tab_panel', { has: page.locator('#description_textarea') });
        // Character management, opened last, lies over character info, so the edit starts without a pointer
        await page.locator('#charInfoTabs .tab-title', { has: page.locator('input[value="description"]') }).evaluate(el => el.click());
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').evaluate(el => el.click());
        await expect(panel).toHaveClass(/\bfield_editing\b/);

        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel')).toHaveClass(/closedDrawer/);
        await expect(panel).toHaveClass(/\bfield_editing\b/);
    });
});
