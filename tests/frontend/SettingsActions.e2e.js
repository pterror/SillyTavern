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

/** @param {any} settingChange */
const settingsOf = settingChange => settingChange.views.find((/** @type {any} */ v) => v.key === 'settings')?.value;

test.describe('settings actions', () => {
    test.beforeEach(testSetup.awaitST);

    test('writes a user-level set to the user settings', async ({ page }) => {
        const opened = settingsOf(await act(page, 'view.open', { key: 'settings' }));
        expect(opened.range).toEqual({ from: 'default', to: 'user' });
        const temp = opened.values['oai_settings.temp_openai'] === 0.55 ? 0.65 : 0.55;
        const settingChange = await act(page, 'settings.set', { path: 'oai_settings.temp_openai', value: temp });
        expect(settingChange.ok).toBe(true);
        expect(settingsOf(settingChange).values['oai_settings.temp_openai']).toBe(temp);
        const stored = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const { settings } = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
            return JSON.parse(settings).oai_settings.temp_openai;
        });
        expect(stored).toBe(temp);
    });

    test('rejects an invalid value for its field', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        const settingChange = await act(page, 'settings.set', { path: 'oai_settings.temp_openai', value: 50 });
        expect(settingChange).toMatchObject({ ok: false, error: expect.stringMatching(/at most/) });
    });

    test('redirects edits for this tab when a range reaches past the user', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        const moved = settingsOf(await act(page, 'settings.range', { from: 'default', to: 'character' }));
        expect(moved.range).toEqual({ from: 'default', to: 'character' });
        const settingChange = await act(page, 'settings.set', { path: 'oai_settings.top_p_openai', value: 0.9 });
        expect(settingChange.ok).toBe(true);
        expect(settingsOf(settingChange).sources['oai_settings.top_p_openai']).toBe('user');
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
            expect(settingsOf(await act(page, 'view.open', { key: 'settings' })).ranges.openai_max_context.max).toBe(32767);
            await page.evaluate(async (url) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const body = JSON.stringify({ chat_completion_source: 'mistralai', reverse_proxy: url });
                const response = await fetch('/api/backends/chat-completions/status', { method: 'POST', headers, body });
                if (!response.ok) throw new Error(`status failed: ${response.status}`);
            }, mock.url);
            expect(settingsOf(await act(page, 'view.open', { key: 'settings' })).ranges.openai_max_context.max).toBe(20000);
            expect(await act(page, 'settings.set', { path: 'oai_settings.openai_max_context', value: 25000 })).toMatchObject({ ok: false });
        } finally {
            await mock.close();
        }
    });
});
