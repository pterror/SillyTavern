import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { deleteWorld, makeWorld, openWorld } from './worlds.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} label tab title prefix
 */
const pageTabs = (page, label) => page.locator(`#tab_strip .layout-group > .tab-strip > .tab-strip-tab[title^="${label}"]`);

/** @param {import('@playwright/test').Page} page */
const homeTab = page => page.locator('#tab_strip .layout-group > .tab-strip > .tab-strip-tab').first();

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} avatar file name
 */
async function createCharacter(page, name) {
    return page.evaluate(async (name) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', 'Hello.');
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, name);
}

/**
 * Selects the character, then opens its Look tab through #character_name_style_inline.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string} name
 */
async function openLook(page, avatar, name) {
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await page.locator('#character_name_style_inline').click();
    await expect(pageTabs(page, 'Look')).toHaveAttribute('title', `Look · ${name}`);
}

test.describe('#tab_strip page tab of a deleted subject', () => {
    test.beforeEach(testSetup.awaitST);

    test('deleteCharacter closes the Look tab in every window, selected or not', async ({ page }) => {
        const name = 'Fleeting';
        const avatar = await createCharacter(page, name);
        await openLook(page, avatar, name);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await openLook(other, avatar, name);
        await homeTab(other).click();
        await expect(homeTab(other)).toHaveAttribute('aria-selected', 'true');

        await page.evaluate(async (avatar) => {
            const { deleteCharacter } = await import('/script.js');
            await deleteCharacter(avatar);
        }, avatar);
        await expect(pageTabs(page, 'Look')).toHaveCount(0);
        await expect(pageTabs(other, 'Look')).toHaveCount(0);
        await other.close();
    });

    test('deleteWorld closes the Worlds tab in every window, selected or not', async ({ page }) => {
        const name = 'Ephemera';
        await makeWorld(page, name);
        await expect(pageTabs(page, 'Worlds')).toHaveAttribute('title', `Worlds · ${name}`);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await openWorld(other, name);
        await homeTab(other).click();
        await expect(homeTab(other)).toHaveAttribute('aria-selected', 'true');
        await expect(pageTabs(other, 'Worlds')).toHaveAttribute('title', `Worlds · ${name}`);

        await deleteWorld(page, name);
        await expect(pageTabs(page, 'Worlds')).toHaveCount(0);
        await expect(pageTabs(other, 'Worlds')).toHaveCount(0);
        await other.close();
    });
});
