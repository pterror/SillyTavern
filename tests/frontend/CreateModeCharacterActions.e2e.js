import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';
import { makeWorld } from './worlds.js';

/** @param {import('@playwright/test').Page} page */
function enabledOptions(page) {
    return page.locator('#char-management-dropdown option').evaluateAll(options => options
        .filter(option => !(/** @type {HTMLOptionElement} */ (option)).disabled)
        .map(option => option.id || 'placeholder'));
}

test.describe('character panel in create mode', () => {
    test.beforeEach(testSetup.awaitST);

    test('disables saved-character actions until saved', async ({ page }) => {
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().executeSlashCommandsWithOptions('/go Seraphina');
        });
        await openCharacterManagementDrawer(page);
        await page.locator('#rm_button_create').click();
        await expect(page.locator('#form_create')).toHaveAttribute('actiontype', 'createcharacter');
        expect(await enabledOptions(page)).toEqual(['set_character_world']);
        await expect(page.locator('#creators_note_styles_button')).toBeHidden();

        await page.locator('#rm_button_selected_ch').click();
        await expect(page.locator('#form_create')).toHaveAttribute('actiontype', 'editcharacter');
        expect(await enabledOptions(page)).toEqual(expect.arrayContaining(['replace_update', 'import_tags', 'convert_to_persona', 'set_as_assistant']));
        await expect(page.locator('#creators_note_styles_button')).toBeVisible();
    });

    test('saves a lorebook linked before creation', async ({ page }) => {
        const book = 'CreateBook';
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().executeSlashCommandsWithOptions('/closechat');
        });
        await makeWorld(page, book);
        await page.locator('#WIDrawerIcon').click();
        // @ts-ignore
        expect(await page.evaluate(() => stTest.context().characterId)).toBeUndefined();

        await openCharacterManagementDrawer(page);
        await page.locator('#rm_button_create').click();
        await page.locator('#character_name_pole').fill('Linked');
        await page.locator('#char-management-dropdown').selectOption({ label: 'Link to World Info' }, { force: true });
        const extras = page.locator('.popup .character_extra_world_info_selector');
        await expect(page.locator('.popup .select2-container')).toBeVisible();
        await extras.evaluate((select, book) => {
            const option = [...(/** @type {HTMLSelectElement} */ (select)).options].find(o => o.text === book);
            if (!option) throw new Error('book not listed');
            option.selected = true;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }, book);
        await page.keyboard.press('Escape');

        const createResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/characters/create');
        // @ts-ignore
        await page.evaluate(() => $('#create_button').click());
        const avatar = await (await createResponse).text();
        await expect.poll(() => page.evaluate(async (fileName) => {
            const { extraBooksOf } = await import('./scripts/world-links.js');
            return extraBooksOf(fileName);
        }, avatar.replace(/\.png$/, ''))).toEqual([book]);
    });
});
