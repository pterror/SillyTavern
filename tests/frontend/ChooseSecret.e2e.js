import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

test.describe('the secret a connection sends', () => {
    /** @type {Awaited<ReturnType<typeof startOpenAICompat>>} */
    let mock;
    test.beforeAll(async () => { mock = await startOpenAICompat(); });
    test.afterAll(async () => { await mock.close(); });

    test('is none until one is chosen, then the one the key manager selects, marked and saved as the connection\'s', async ({ page }) => {
        await testSetup.awaitST({ page });
        const ids = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const write = async (value, label) => (await (await fetch('/api/secrets/write', { method: 'POST', headers, body: JSON.stringify({ key: 'api_key_custom', value, label }) })).json()).id;
            return { first: await write('first-key', 'first'), newest: await write('newest-key', 'newest') };
        });
        await page.reload();
        await testSetup.awaitST({ page });
        await connectOpenAICompat(page, mock.url);
        expect(mock.log.filter(entry => entry.url.includes('/models')).at(-1)?.authorization ?? '', 'no key is chosen: none is sent').not.toMatch(/-key/);

        await page.locator('#API-status-top').click();
        await page.locator('.manage-api-keys[data-key="api_key_custom"]').click();
        const first = page.locator('dialog[open] .secretKeyManagerItem', { hasText: 'first' });
        await first.locator('[data-action="choose-secret"]').click();
        await expect(first).toHaveClass(/chosen/);
        await expect(page.locator('dialog[open] .secretKeyManagerItem.chosen')).toHaveCount(1);
        await page.locator('dialog[open] .popup-button-ok').click();

        const saved = () => page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const reply = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
            const settings = JSON.parse(reply.settings);
            return [settings.oai_settings.secret_id, settings.textgenerationwebui_settings.secret_id];
        });
        await expect.poll(saved).toEqual([ids.first, ids.first]);
        await expect(page.locator('#api_key_custom')).toHaveAttribute('placeholder', /\(first\)/);
        await page.locator('#api_button_openai').click();
        await expect.poll(() => mock.log.filter(entry => entry.url.includes('/models')).at(-1)?.authorization).toBe('Bearer first-key');
    });
});
