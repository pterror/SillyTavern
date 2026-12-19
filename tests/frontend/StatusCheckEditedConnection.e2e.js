import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

test('chat-completions/status: checks the edited #custom_api_url_text before it is saved', async ({ page }) => {
    const first = await startOpenAICompat();
    const second = await startOpenAICompat();
    try {
        await testSetup.awaitST({ page });
        await connectOpenAICompat(page, first.url);
        expect(first.log.filter(entry => entry.url.includes('/models')).length).toBeGreaterThan(0);

        await page.locator('#API-status-top').click();
        await page.locator('#custom_api_url_text').fill(second.url);
        await page.locator('#custom_model_id').blur();
        const checked = page.waitForResponse(response => response.url().endsWith('/api/backends/chat-completions/status'));
        await page.locator('#api_button_openai').click();
        const response = await checked;
        expect(response.ok()).toBe(true);
        expect(JSON.parse(response.request().postData() ?? '{}').settings_changes?.keys, 'status request carries settings_changes').toBeTruthy();
        expect(second.log.filter(entry => entry.url.includes('/models')).length, 'second (edited) URL received /models').toBeGreaterThan(0);
        // @ts-ignore
        await expect.poll(() => page.evaluate(() => stTest.context().onlineStatus)).not.toBe('no_connection');
    } finally {
        await first.close();
        await second.close();
    }
});
