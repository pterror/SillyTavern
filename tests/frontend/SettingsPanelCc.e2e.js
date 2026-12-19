import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 */
async function stored(page) {
    return page.evaluate(async () => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const { settings } = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
        return JSON.parse(settings);
    });
}

/**
 * Saves `main_api: 'openai'` with `source` as the chat completion source; the panel renders only the active
 * connection's fields.
 * @param {import('@playwright/test').Page} page
 * @param {string} source
 */
async function connectChat(page, source) {
    await page.evaluate(async (source) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const keys = { main_api: 'openai', 'oai_settings.chat_completion_source': source };
        const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
        if (!response.ok) throw new Error(`save-partial: ${response.status}`);
    }, source);
}

test.describe('chat completion settings panel', () => {
    test.beforeEach(testSetup.awaitST);

    test('renders #temp_counter_openai only once main_api is openai', async ({ page }) => {
        await expect(page.locator('#temp_counter_openai')).not.toBeAttached();
        await connectChat(page, 'openai');
        await expect(page.locator('#temp_counter_openai')).toBeAttached();
    });

    test('ignores save-partial writes to server-owned oai_settings.top_p_openai', async ({ page }) => {
        await connectChat(page, 'openai');
        await expect(page.locator('#temp_counter_openai')).toBeAttached();
        const before = (await stored(page)).oai_settings.top_p_openai;
        await page.evaluate(async (value) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const keys = { 'oai_settings.top_p_openai': value };
            await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
        }, before === 0.31 ? 0.32 : 0.31);
        expect((await stored(page)).oai_settings.top_p_openai).toBe(before);
    });

    test('commits #claude_assistant_impersonation from .expanded_editor on Escape', async ({ page }) => {
        await connectChat(page, 'claude');
        await expect(page.locator('#claude_assistant_impersonation')).toBeAttached();
        await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.editor_maximize[data-for="claude_assistant_impersonation"]')).click());
        const editor = page.locator('.expanded_editor .cm-content');
        await expect(editor).toBeVisible();
        await editor.fill('Sure, here goes:');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await stored(page)).oai_settings.assistant_impersonation).toBe('Sure, here goes:');
        await expect(page.locator('#claude_assistant_impersonation')).toHaveValue('Sure, here goes:');
    });
});
