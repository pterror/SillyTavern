import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

test('/api/generation/raw: sends custom_stopping_strings as chat completion stop with macros substituted', async ({ page }) => {
    const mock = await startOpenAICompat();
    try {
        await testSetup.awaitST({ page });
        await connectOpenAICompat(page, mock.url);
        await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const keys = { 'power_user.custom_stopping_strings': JSON.stringify(['\nEND', '{{user}}:']), 'power_user.custom_stopping_strings_macro': true };
            const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
            if (!response.ok) throw new Error(`save-partial: ${response.status}`);
        });
        const status = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/generation/raw', { method: 'POST', headers, body: JSON.stringify({ prompt: 'Hello', instruct: false }) });
            return response.status;
        });
        expect(status).toBe(200);
        const completion = mock.log.filter(entry => entry.url.includes('/chat/completions')).at(-1);
        expect(completion?.body.stop).toEqual(['\nEND', 'User:']);
    } finally {
        await mock.close();
    }
});
