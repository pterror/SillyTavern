import { test, expect } from './fixtures.js';
import { testSetup, openInfoTab, pasteInto } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, string>} values
 * @returns {Promise<string>}
 */
async function createAndOpen(page, values) {
    const avatar = await page.evaluate(async (values) => {
        // @ts-ignore
        const ctx = stTest.context();
        const form = new FormData();
        form.append('ch_name', 'LiveCard');
        form.append('first_mes', 'Greeting');
        for (const [key, value] of Object.entries(values)) form.append(key, value);
        const headers = ctx.getRequestHeaders();
        delete headers['Content-Type'];
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        return (await response.text()).trim();
    }, values);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().selectCharacterById(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar);
    return avatar;
}

test.describe('card field editor', () => {
    test.beforeEach(testSetup.awaitST);

    test('Ctrl+B toggles bold only while enable_md_hotkeys is on', async ({ page }) => {
        await createAndOpen(page, { personality: 'kind' });
        await openInfoTab(page, 'personality');
        const setKeys = (/** @type {boolean} */ on) => page.evaluate(async (on) => {
            (await import('/scripts/view-state.js')).setViewState('enable_md_hotkeys', on);
        }, on);
        await setKeys(true);
        await page.locator('.field_edit_toggle[data-for="personality_textarea"]').click();
        await expect(page.locator('#charInfoTab_personality .cm-content')).toBeFocused();
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+b');
        await expect(page.locator('#personality_textarea')).toHaveValue('**kind**');
        await page.keyboard.press('Control+b');
        await expect(page.locator('#personality_textarea')).toHaveValue('kind');
        await setKeys(false);
        await page.keyboard.press('Control+b');
        await expect(page.locator('#personality_textarea')).toHaveValue('kind');
        await page.locator('.field_edit_cancel[data-for="personality_textarea"]').click();
    });

    test.describe('paste', () => {
        /** @param {import('@playwright/test').Page} page */
        async function editPersonality(page) {
            await createAndOpen(page, { personality: 'Before' });
            await openInfoTab(page, 'personality');
            await page.locator('.field_edit_toggle[data-for="personality_textarea"]').click();
            await expect(page.locator('#charInfoTab_personality .cm-content')).toBeFocused();
            await page.keyboard.press('Control+End');
            await page.keyboard.type(' ');
            return page.locator('#charInfoTab_personality .cm-content');
        }
        const value = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#personality_textarea').inputValue();

        test('pastes a URL over a selection as-is; Ctrl+Alt+V makes it a markdown link', async ({ page }) => {
            const content = await editPersonality(page);
            await page.keyboard.type('the docs');
            await page.keyboard.press('Control+Shift+ArrowLeft');
            await page.keyboard.press('Control+Shift+ArrowLeft');
            await pasteInto(content, { 'text/plain': 'https://example.com/a_(b)' });
            expect(await value(page)).toBe('Before https://example.com/a_(b)');
            await page.keyboard.press('Control+Alt+v');
            expect(await value(page)).toBe('Before [the docs](https://example.com/a_%28b%29)');
            await page.locator('.field_edit_cancel[data-for="personality_textarea"]').click();
        });

        test('pastes a URL as-is with no selection and shows no .paste-picker', async ({ page }) => {
            const content = await editPersonality(page);
            await pasteInto(content, { 'text/plain': 'https://example.com/' });
            expect(await value(page)).toBe('Before https://example.com/');
            await expect(page.locator('#charInfoTab_personality .paste-picker')).toHaveCount(0);
            await page.locator('.field_edit_cancel[data-for="personality_textarea"]').click();
        });
    });

});
