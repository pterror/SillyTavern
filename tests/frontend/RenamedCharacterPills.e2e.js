import { test, expect } from './fixtures.js';
import { testSetup, openInfoTab } from './frontent-test-utils.js';
import { openCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.beforeEach(testSetup.awaitST);

test('shows a renamed character\'s new name in its card\'s pills and in the chat', async ({ page }) => {
    const avatar = await page.evaluate(async () => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', 'Oldname');
        form.set('description', 'I am {{char}}.');
        form.set('scenario', 'Scene of {{char}}.');
        form.set('first_mes', 'Hello from {{char}}.');
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        return (await response.text()).trim();
    });
    await openCharacter(page, avatar);
    const pill = (/** @type {string} */ id) => page.locator(`.field_preview[data-for="${id}"] [data-macro-name="char"]`);
    const chatPill = page.locator('#chat .mes[mesid="0"] .mes_text [data-macro-name="char"]');
    await openInfoTab(page, 'description');
    for (const id of ['description_textarea', 'scenario_pole', 'greeting_field']) await expect(pill(id)).toHaveText('Oldname');
    await expect(chatPill).toHaveText('Oldname');

    expect(await page.evaluate(async () => (await import('/script.js')).renameCharacter('Newname', { silent: true }))).toBe(true);

    for (const id of ['description_textarea', 'scenario_pole', 'greeting_field']) await expect(pill(id)).toHaveText('Newname');
    await expect(chatPill).toHaveText('Newname');
    await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
    await expect(page.locator('.chat-editor [data-macro-name="char"]')).toHaveText('Newname');
    await page.locator('.field_edit_cancel[data-for="description_textarea"]').click();
});
