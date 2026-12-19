import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {unknown} payload
 */
async function act(page, type, payload) {
    return page.evaluate(async ({ type, payload }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/ui/action', { method: 'POST', headers, body: JSON.stringify({ type, payload }) });
        return response.json();
    }, { type, payload });
}

/** #openai_logit_bias_preset options and entries, page logit_bias, stored presets' chat/logit_bias, and levels on. */
const shown = (/** @type {import('@playwright/test').Page} */ page) => page.evaluate(() => {
    // @ts-ignore
    const { newUi, chatCompletionSettings } = stTest.context();
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('openai_logit_bias_preset'));
    return {
        options: [...select.options].filter(option => option.value !== '').map(option => option.value),
        selected: select.value,
        entries: [...document.querySelectorAll('#openai_settings .openai_logit_bias_list input.openai_logit_bias_text')].map(input => /** @type {HTMLInputElement} */ (input).value),
        logitBias: chatCompletionSettings.logit_bias.map(entry => entry.text),
        stored: Object.fromEntries(newUi.presets.all().map(preset => [preset.name, preset.settings['chat/logit_bias']?.map(entry => entry.text)])),
        on: newUi.settings.shown()?.levels.filter(present => present.on).map(present => present.name) ?? [],
    };
});

test.describe('#openai_logit_bias_preset', () => {
    test.beforeEach(testSetup.awaitST);

    test('lists presets with chat/logit_bias, switches one on, saves edits into it and deletes it', async ({ page }) => {
        await act(page, 'view.open', { key: 'presets' });
        await act(page, 'view.open', { key: 'settings' });
        const lantern = [{ id: 'b1', text: 'lantern', value: -5 }];
        expect((await act(page, 'presets.all.import', { name: 'Lantern bias', settings: { 'chat/logit_bias': lantern }, overwrite: false })).ok).toBe(true);
        expect((await act(page, 'presets.all.import', { name: 'Not a bias', settings: { 'chat/logit_bias': [], 'chat/temperature': 0.5 }, overwrite: false })).ok).toBe(true);
        await expect.poll(async () => (await shown(page)).options).toContain('Lantern bias');
        expect((await shown(page)).options).not.toContain('Not a bias');

        await page.evaluate(() => {
            // @ts-ignore
            $('#openai_logit_bias_preset').val('Lantern bias').trigger('change');
        });
        await expect.poll(async () => (await shown(page)).logitBias).toEqual(['lantern']);
        await expect.poll(() => shown(page)).toMatchObject({ selected: 'Lantern bias', entries: ['lantern'] });
        expect((await shown(page)).on).toContain('Lantern bias');

        await page.evaluate(() => {
            // @ts-ignore
            $('#openai_logit_bias_new_entry').trigger('click');
            // @ts-ignore
            $('#openai_settings .openai_logit_bias_list input.openai_logit_bias_text').first().val('ember').trigger('input');
        });
        await expect.poll(async () => (await shown(page)).stored['Lantern bias']).toEqual(['lantern', 'ember']);
        await expect.poll(async () => (await shown(page)).logitBias).toEqual(['lantern', 'ember']);
        expect((await shown(page)).entries).toEqual(['ember', 'lantern']);

        await page.evaluate(() => {
            // @ts-ignore
            $('#openai_logit_bias_delete_preset').trigger('click');
        });
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect.poll(async () => (await shown(page)).options).not.toContain('Lantern bias');
        expect(Object.keys((await shown(page)).stored)).not.toContain('Lantern bias');
    });
});
