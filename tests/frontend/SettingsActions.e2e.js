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
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/ui/action', { method: 'POST', headers, body: JSON.stringify({ type, payload }) });
        return response.json();
    }, { type, payload });
}

/**
 * The settings view as the page's window holds it; the server pushes it on the window's stream.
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

    test('offers the levels the tab has, and refuses a range naming another', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        await expect.poll(async () => (await shownSettings(page))?.levels.map(({ level }) => level)).toEqual(expect.arrayContaining(['default', 'user', 'tab']));
        const levels = (await shownSettings(page)).levels.map(({ level }) => level);
        // Each preset is a level of its own, `preset:<key>`.
        expect(levels.some(level => /^preset:./.test(level))).toBe(true);
        expect(levels).not.toContain('character');
        expect(levels).not.toContain('chat');
        expect(await act(page, 'settings.range', { from: 'default', to: 'character' })).toMatchObject({ ok: false });
        await expect.poll(async () => (await shownSettings(page))?.range).toEqual({ from: 'default', to: 'user' });
    });

    test('writes at the tab level, and takes the statement back there', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        expect((await act(page, 'settings.range', { from: 'default', to: 'tab' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.range).toEqual({ from: 'default', to: 'tab' });
        const before = (await shownSettings(page)).values['oai_settings.top_p_openai'];
        const value = before === 0.9 ? 0.8 : 0.9;
        expect((await act(page, 'settings.set', { path: 'oai_settings.top_p_openai', value })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.sources['oai_settings.top_p_openai']).toBe('tab');
        expect((await shownSettings(page)).values['oai_settings.top_p_openai']).toBe(value);
        expect((await shownSettings(page)).counts.tab).toBe(1);
        expect((await act(page, 'settings.unset', { path: 'oai_settings.top_p_openai' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.values['oai_settings.top_p_openai']).toBe(before);
    });

    test('takes model limits from the source model list', async ({ page }) => {
        const mock = await startOpenAICompat({ models: [{ id: 'mock-m', max_context_length: 20000 }] });
        try {
            await page.evaluate(async () => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const keys = { main_api: 'openai', 'oai_settings.chat_completion_source': 'mistralai', 'oai_settings.mistralai_model': 'mock-m' };
                const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
                if (!response.ok) throw new Error(`seeding the source failed: ${response.status}`);
            });
            await act(page, 'view.open', { key: 'settings' });
            await expect.poll(async () => (await shownSettings(page))?.ranges.openai_max_context.max).toBe(32767);
            // The status check reads the connection from the settings: the source, and the proxy it is checked through.
            await page.evaluate(async (url) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const keys = { 'oai_settings.reverse_proxy': url };
                const saved = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
                if (!saved.ok) throw new Error(`pointing the source at the mock failed: ${saved.status}`);
                const response = await fetch('/api/backends/chat-completions/status', { method: 'POST', headers, body: '{}' });
                if (!response.ok) throw new Error(`status failed: ${response.status}`);
            }, mock.url);
            await act(page, 'view.open', { key: 'settings' });
            await expect.poll(async () => (await shownSettings(page))?.ranges.openai_max_context.max).toBe(20000);
            expect(await act(page, 'settings.set', { path: 'oai_settings.openai_max_context', value: 25000 })).toMatchObject({ ok: false });
        } finally {
            await mock.close();
        }
    });

    test('shows the prompts, their order and logit bias as a preset is switched off and on', async ({ page }) => {
        const shown = () => page.evaluate(() => {
            // @ts-ignore
            const { chatCompletionSettings, textCompletionSettings } = stTest.context();
            const order = chatCompletionSettings.prompt_order.find(entry => String(entry.character_id) === '100001')?.order ?? [];
            return {
                main: chatCompletionSettings.prompts.find(prompt => prompt.identifier === 'main')?.content,
                quickEdit: /** @type {HTMLTextAreaElement | null} */ (document.getElementById('main_prompt_quick_edit_textarea'))?.value,
                listed: [...document.querySelectorAll('#completion_prompt_manager_list [data-pm-identifier]')].map(item => item.getAttribute('data-pm-identifier')),
                ordered: order.map(entry => entry.identifier),
                bias: textCompletionSettings.logit_bias.map(entry => entry.text),
                biasShown: [...document.querySelectorAll('#textgenerationwebui_api-settings .logit_bias_list input.logit_bias_text')].map(input => /** @type {HTMLInputElement} */ (input).value),
            };
        });
        // The prompt manager lists the prompts with chat completion chosen and its panel open.
        await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys: { main_api: 'openai' } }) });
            if (!response.ok) throw new Error(`choosing the API failed: ${response.status}`);
        });
        await page.reload();
        await testSetup.awaitST({ page });
        await page.locator('#ai-config-button .drawer-toggle').click();
        await expect(page.locator('#completion_prompt_manager_list [data-pm-identifier]').first()).toBeVisible();
        const before = await shown();
        const { settings, keys } = await page.evaluate(async () => {
            const { settingAtPage } = await import('/scripts/setting-schemas.js');
            // @ts-ignore
            const { chatCompletionSettings } = stTest.context();
            const prompts = structuredClone(chatCompletionSettings.prompts);
            prompts.find(prompt => prompt.identifier === 'main').content = 'From the preset.';
            const promptOrder = structuredClone(chatCompletionSettings.prompt_order);
            const global = promptOrder.find(entry => String(entry.character_id) === '100001');
            global.order = [...global.order].reverse();
            const logitBias = [{ id: 'b1', text: 'lantern', value: -5 }];
            return {
                settings: {
                    [settingAtPage('oai_settings.prompts')]: prompts,
                    [settingAtPage('oai_settings.prompt_order')]: promptOrder,
                    [settingAtPage('textgenerationwebui_settings.logit_bias')]: logitBias,
                    // The main prompt's quick edit is the system prompt both modes read.
                    'sysprompt/content': 'From the preset.',
                },
                keys: { 'oai_settings.prompts': prompts, 'oai_settings.prompt_order': promptOrder, 'textgenerationwebui_settings.logit_bias': logitBias, 'power_user.sysprompt.content': 'From the preset.' },
            };
        });
        expect((await act(page, 'presets.all.import', { name: 'Prompts', settings, overwrite: false })).ok).toBe(true);
        expect((await act(page, 'presets.all.switchOn', { name: 'Prompts' })).ok).toBe(true);
        // The user's level states these settings itself, so switching the preset on doesn't show it; the user's
        // statements of what the preset now gives are taken back by a save of the same values, sent past the page.
        await page.evaluate(async (keys) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
            if (!response.ok) throw new Error(`saving failed: ${response.status}`);
        }, keys);
        const fromPreset = {
            main: 'From the preset.',
            quickEdit: 'From the preset.',
            ordered: [...before.ordered].reverse(),
            bias: ['lantern'],
            biasShown: ['lantern'],
        };
        await expect.poll(shown).toMatchObject(fromPreset);
        await expect.poll(async () => (await shown()).listed).toEqual(fromPreset.ordered.filter(identifier => before.listed.includes(identifier)));

        await act(page, 'view.open', { key: 'settings' });
        await expect.poll(async () => (await shownSettings(page))?.levels.some(({ name }) => name === 'Prompts')).toBe(true);
        const level = (await shownSettings(page)).levels.find(({ name }) => name === 'Prompts').level;
        expect((await act(page, 'settings.switch', { level, on: false })).ok).toBe(true);
        await expect.poll(async () => (await shown()).main).toBe(before.main);
        const off = await shown();
        expect(off).toMatchObject({ quickEdit: before.quickEdit, ordered: before.ordered, bias: before.bias, biasShown: before.biasShown });
        await expect.poll(async () => (await shown()).listed).toEqual(before.listed);

        expect((await act(page, 'settings.switch', { level, on: true })).ok).toBe(true);
        await expect.poll(shown).toMatchObject(fromPreset);
        await expect.poll(async () => (await shown()).listed).toEqual(fromPreset.ordered.filter(identifier => before.listed.includes(identifier)));
    });
});
