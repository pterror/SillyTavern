import http from 'node:http';
import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

/**
 * Mock KoboldCpp server answering the status check: /api/v1/model, the version probes and /v1/models.
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
function startKoboldCpp() {
    const server = http.createServer((req, res) => {
        const answers = /** @type {Record<string, unknown>} */ ({
            '/api/v1/model': { result: 'koboldcpp/mock' },
            '/api/v1/info/version': { result: '1.2.5' },
            '/api/extra/version': { result: 'KoboldCpp', version: '1.80' },
            '/v1/models': { object: 'list', data: [{ id: 'koboldcpp/mock', object: 'model' }] },
        });
        const path = (req.url ?? '').split('?')[0];
        req.resume();
        res.writeHead(Object.hasOwn(answers, path) ? 200 : 404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answers[path] ?? {}));
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
        const address = /** @type {import('node:net').AddressInfo} */ (server.address());
        resolve({ url: `http://127.0.0.1:${address.port}`, close: () => new Promise(done => server.close(() => done(undefined))) });
    }));
}

/**
 * Values of `names` from /api/settings/resolve.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 */
function resolved(page, names) {
    return page.evaluate(async (names) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const reply = await (await fetch('/api/settings/resolve', { method: 'POST', headers, body: JSON.stringify({ names }) })).json();
        return names.map(name => reply.values[name]?.value);
    }, names);
}

test.describe('connection/type', () => {
    test('matches #main_api and #chat_completion_source, with connection/model and connection/url', async ({ page }) => {
        const mock = await startOpenAICompat();
        try {
            await testSetup.awaitST({ page });
            await connectOpenAICompat(page, mock.url, 'qwen');
            await expect.poll(() => resolved(page, ['connection/type', 'connection/mode', 'connection/model', 'connection/url']))
                .toEqual(['openai_compatible', 'chat', 'qwen', mock.url]);
            await page.reload();
            await testSetup.awaitST({ page });
            await expect(page.locator('#main_api')).toHaveValue('openai');
            await expect(page.locator('#chat_completion_source')).toHaveValue('custom');
            await expect(page.locator('#custom_api_url_text')).toHaveValue(mock.url);
            await expect(page.locator('#custom_model_id')).toHaveValue('qwen');
        } finally {
            await mock.close();
        }
    });

    test('kobold shows as textgenerationwebui koboldcpp once the server reports KoboldCpp', async ({ page }) => {
        const kobold = await startKoboldCpp();
        try {
            await testSetup.awaitST({ page });
            await page.locator('#API-status-top').click();
            await page.locator('#main_api').waitFor({ state: 'visible' });
            await page.selectOption('#main_api', 'kobold', { force: true });
            await page.locator('#api_url_text').fill(kobold.url);
            await page.locator('#api_url_text').blur();
            await page.locator('#api_button').click();
            await expect.poll(() => resolved(page, ['connection/type', 'connection/url'])).toEqual(['kobold', kobold.url]);
            await expect(page.locator('#main_api')).toHaveValue('textgenerationwebui', { timeout: 15000 });
            await expect(page.locator('#textgen_type')).toHaveValue('koboldcpp');
            await expect(page.locator('#koboldcpp_api_url_text')).toHaveValue(kobold.url);
            expect(await resolved(page, ['connection/type']), 'connection/type stays kobold after the UI switches to koboldcpp').toEqual(['kobold']);
        } finally {
            await kobold.close();
        }
    });
});
