import { test, expect } from './fixtures.js';
import { testSetup, setStackedDrawers } from './frontent-test-utils.js';

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>}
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
    }, `EditLock-${Date.now()}`);
    await page.locator('#charInfoDrawerIcon').click();
    await page.evaluate(async (avatar) => {
        await window['stTest'].context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
    await expect(page.locator('#char-info-panel')).toHaveClass(/openDrawer/);
    return avatar;
}

/** @param {import('@playwright/test').Locator} layer */
const isCut = layer => layer.evaluate(el => el.dataset.stackCut === 'true');

test.describe('stacked drawers during an edit', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test.afterEach(async ({ page }) => {
        await setStackedDrawers(page, false);
    });

    test('keeps the chat on top while a message is edited', async ({ page }) => {
        await setStackedDrawers(page, true);
        await openNewCharacter(page);
        await page.locator('#charInfoDrawerIcon').click();
        await expect(page.locator('#char-info-panel')).toHaveClass(/closedDrawer/);
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await expect(page.locator('.mes_editor .cm-content')).toHaveCount(1);

        await page.locator('#user-settings-button .drawer-icon').click();
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
        await expect.poll(() => isCut(page.locator('#user-settings-block'))).toBe(true);
        expect(await isCut(page.locator('#sheld'))).toBe(false);

        await page.locator('#chat .mes[mesid="0"] .mes_edit_cancel').click();
        await expect(page.locator('.mes_editor .cm-content')).toHaveCount(0);
        await expect.poll(() => isCut(page.locator('#sheld'))).toBe(false);
    });
});
