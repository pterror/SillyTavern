import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

test('connection check: sends the api_key_custom secret selected by oai_settings.secret_id, not the newest', async ({ page }) => {
    const mock = await startOpenAICompat();
    try {
        await testSetup.awaitST({ page });
        const chosen = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const write = async (value, label) => (await (await fetch('/api/secrets/write', { method: 'POST', headers, body: JSON.stringify({ key: 'api_key_custom', value, label }) })).json()).id;
            const second = await write('second-key', 'second');
            await write('newest-key', 'newest');
            const keys = { 'oai_settings.secret_id': second };
            const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
            if (!response.ok) throw new Error(`save-partial: ${response.status}`);
            return second;
        });
        expect(chosen).toBeTruthy();
        await page.reload();
        await testSetup.awaitST({ page });
        await connectOpenAICompat(page, mock.url);
        const checks = mock.log.filter(entry => entry.url.includes('/models'));
        expect(checks.length).toBeGreaterThan(0);
        expect(checks.at(-1)?.authorization).toBe('Bearer second-key');
        const status = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            return (await fetch('/api/generation/raw', { method: 'POST', headers, body: JSON.stringify({ prompt: 'Hello', instruct: false }) })).status;
        });
        expect(status).toBe(200);
        expect(mock.log.filter(entry => entry.url.includes('/chat/completions')).at(-1)?.authorization).toBe('Bearer second-key');
    } finally {
        await mock.close();
    }
});
