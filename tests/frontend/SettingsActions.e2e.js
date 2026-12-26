import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { startOpenAICompat } from './openai-mock-server.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {unknown} payload
 */
async function act(page, type, payload) {
    return page.evaluate(async ({ type, payload }) => {
        const { actingSession, connected } = await import('/scripts/request-headers.js');
        return connected.session.act(actingSession(), type, payload);
    }, { type, payload });
}

/**
 * newUi.settings.shown(): the settings view the server pushed on this window's stream, or null.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<any>}
 */
const shownSettings = page => page.evaluate(() => {
    // @ts-ignore
    const shown = stTest.context().newUi.settings.shown();
    return shown === undefined ? null : JSON.parse(JSON.stringify(shown));
});

test.describe('settings actions', () => {
    test.beforeEach(testSetup.awaitST);

    test('lists default, user, tab and preset:* levels; settings.range rejects character', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        await expect.poll(async () => (await shownSettings(page))?.levels.map(({ level }) => level)).toEqual(expect.arrayContaining(['default', 'user', 'tab']));
        const levels = (await shownSettings(page)).levels.map(({ level }) => level);
        // Each preset is a level of its own, `preset:<key>`.
        expect(levels.some(level => /^preset:./.test(level))).toBe(true);
        expect(levels).not.toContain('character');
        expect(levels).not.toContain('here');
        expect(await act(page, 'settings.range', { from: 'default', to: 'character' })).toMatchObject({ ok: false });
        await expect.poll(async () => (await shownSettings(page))?.range).toEqual({ from: 'default', to: 'user' });
    });

    test('settings.set writes at the tab level; settings.unset reverts it', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        expect((await act(page, 'settings.range', { from: 'default', to: 'tab' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.range).toEqual({ from: 'default', to: 'tab' });
        const before = (await shownSettings(page)).values['chat/top_p'];
        const value = before === 0.9 ? 0.8 : 0.9;
        expect((await act(page, 'settings.set', { setting: 'chat/top_p', level: 'tab', value })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.sources['chat/top_p']).toBe('tab');
        expect((await shownSettings(page)).values['chat/top_p']).toBe(value);
        expect((await shownSettings(page)).counts.tab).toBe(1);
        expect((await act(page, 'settings.unset', { setting: 'chat/top_p', level: 'tab' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.values['chat/top_p']).toBe(before);
    });

    test('caps openai_max_context at the source model list max_context_length', async ({ page }) => {
        const mock = await startOpenAICompat({ models: [{ id: 'mock-m', max_context_length: 20000 }] });
        try {
            await page.evaluate(async () => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const keys = { main_api: 'openai', 'oai_settings.chat_completion_source': 'mistralai', 'oai_settings.mistralai_model': 'mock-m' };
                const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
                if (!response.ok) throw new Error(`save-partial (source) failed: ${response.status}`);
            });
            await act(page, 'view.open', { key: 'settings' });
            await expect.poll(async () => (await shownSettings(page))?.ranges['chat/openai_max_context'].max).toBe(32767);
            // chat-completions/status reads the source and oai_settings.reverse_proxy from the saved settings.
            await page.evaluate(async (url) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const keys = { 'oai_settings.reverse_proxy': url };
                const saved = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
                if (!saved.ok) throw new Error(`save-partial (reverse_proxy) failed: ${saved.status}`);
                const response = await fetch('/api/backends/chat-completions/status', { method: 'POST', headers, body: '{}' });
                if (!response.ok) throw new Error(`status failed: ${response.status}`);
            }, mock.url);
            await act(page, 'view.open', { key: 'settings' });
            await expect.poll(async () => (await shownSettings(page))?.ranges['chat/openai_max_context'].max).toBe(20000);
            expect(await act(page, 'settings.set', { setting: 'chat/openai_max_context', level: 'user', value: 25000 })).toMatchObject({ ok: false });
        } finally {
            await mock.close();
        }
    });

    test('settings.switch applies a preset\'s prompt layout and logit_bias on, reverts them off', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        const shown = async () => ({
            layout: /** @type {{ id: string }[]} */ ((await shownSettings(page))?.values['prompt/layout'] ?? []).map(section => section.id),
            ...await page.evaluate(() => ({
                // @ts-ignore
                bias: stTest.context().textCompletionSettings.logit_bias.map(entry => entry.text),
                biasShown: [...document.querySelectorAll('#textgenerationwebui_api-settings .logit_bias_list input.logit_bias_text')].map(input => /** @type {HTMLInputElement} */ (input).value),
            })),
        });
        await expect.poll(async () => (await shown()).layout.length).toBeGreaterThan(0);
        const before = await shown();
        const layout = [...(await shownSettings(page)).values['prompt/layout']].reverse();
        const settings = { 'prompt/layout': layout, 'text/logit_bias': [{ id: 'b1', text: 'lantern', value: -5 }] };
        expect((await act(page, 'presets.all.import', { name: 'Prompts', settings, overwrite: false })).ok).toBe(true);
        expect((await act(page, 'presets.all.switchOn', { name: 'Prompts' })).ok).toBe(true);
        const fromPreset = { layout: layout.map(section => section.id), bias: ['lantern'], biasShown: ['lantern'] };
        await expect.poll(shown).toEqual(fromPreset);

        const level = (await shownSettings(page)).levels.find(({ name }) => name === 'Prompts').level;
        expect((await act(page, 'settings.switch', { level, on: false })).ok).toBe(true);
        await expect.poll(shown).toEqual(before);
        expect((await act(page, 'settings.switch', { level, on: true })).ok).toBe(true);
        await expect.poll(shown).toEqual(fromPreset);
    });
});
