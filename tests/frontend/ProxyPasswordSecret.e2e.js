import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { startOpenAICompat } from './openai-mock-server.js';

test.describe('#openai_proxy_access_key', () => {
    /** @type {Awaited<ReturnType<typeof startOpenAICompat>>} */
    let mock;
    test.beforeAll(async () => { mock = await startOpenAICompat(); });
    test.afterAll(async () => { await mock.close(); });

    test('is stored as a secret, set as oai_settings.secret_id and sent to the proxy instead of api_key_openai', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.locator('#API-status-top').click();
        await page.locator('#main_api').selectOption('openai');
        await page.locator('#chat_completion_source').selectOption('openai');
        // The proxy fields are in a closed drawer, so set them through jQuery. api_key_openai is written but not selected.
        await page.evaluate(async (url) => {
            const headers = window['stTest'].context().getRequestHeaders();
            await fetch('/api/secrets/write', { method: 'POST', headers, body: JSON.stringify({ key: 'api_key_openai', value: 'sk-source-key' }) });
            const $ = window['$'];
            $('#openai_reverse_proxy').val(url).trigger('input');
            $('#openai_proxy_access_key').val('proxy-pw').trigger('change');
        }, mock.url);
        await expect(page.locator('#openai_proxy_access_key')).toHaveValue('');
        await page.locator('#api_button_openai').click();
        // Connecting through a proxy opens a confirmation popup.
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect.poll(() => mock.log.filter(entry => entry.url.endsWith('/models')).map(entry => entry.authorization)).toContain('Bearer proxy-pw');
        expect(mock.log.map(entry => entry.authorization)).not.toContain('Bearer sk-source-key');

        const saved = () => page.evaluate(async () => {
            const headers = window['stTest'].context().getRequestHeaders();
            const reply = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
            return JSON.parse(reply.settings).oai_settings;
        });
        await expect.poll(async () => (await saved()).secret_id).toBeTruthy();
        expect((await saved()).proxy_password).toBeUndefined();
    });
});
