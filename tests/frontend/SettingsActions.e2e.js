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
        await expect.poll(async () => (await shownSettings(page))?.levels.map(({ level }) => level)).toEqual(expect.arrayContaining(['default', 'preset', 'user', 'tab']));
        const levels = (await shownSettings(page)).levels.map(({ level }) => level);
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
            await page.evaluate(async (url) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const body = JSON.stringify({ chat_completion_source: 'mistralai', reverse_proxy: url });
                const response = await fetch('/api/backends/chat-completions/status', { method: 'POST', headers, body });
                if (!response.ok) throw new Error(`status failed: ${response.status}`);
            }, mock.url);
            await act(page, 'view.open', { key: 'settings' });
            await expect.poll(async () => (await shownSettings(page))?.ranges.openai_max_context.max).toBe(20000);
            expect(await act(page, 'settings.set', { path: 'oai_settings.openai_max_context', value: 25000 })).toMatchObject({ ok: false });
        } finally {
            await mock.close();
        }
    });
});
