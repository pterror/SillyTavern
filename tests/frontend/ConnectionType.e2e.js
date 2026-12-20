import http from 'node:http';
import { test, expect } from './fixtures.js';
import { connectWith, testSetup } from './frontent-test-utils.js';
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
    test('follows main_api and oai_settings.chat_completion_source, with connection/model and connection/url', async ({ page }) => {
        const mock = await startOpenAICompat();
        try {
            await testSetup.awaitST({ page });
            await connectOpenAICompat(page, mock.url, 'qwen');
            await expect.poll(() => resolved(page, ['connection/type', 'connection/mode', 'connection/model', 'connection/url']))
                .toEqual(['openai_compatible', 'chat', 'qwen', mock.url]);
        } finally {
            await mock.close();
        }
    });

    test('kobold shows as textgenerationwebui koboldcpp once the server reports KoboldCpp', async ({ page }) => {
        const kobold = await startKoboldCpp();
        try {
            await testSetup.awaitST({ page });
            await connectWith(page, { main_api: 'kobold', 'kai_settings.api_server': kobold.url }, {
                main_api: 'textgenerationwebui',
                'textgenerationwebui_settings.type': 'koboldcpp',
                'textgenerationwebui_settings.server_urls.koboldcpp': kobold.url,
            });
            await expect.poll(() => resolved(page, ['connection/type', 'connection/url'])).toEqual(['kobold', kobold.url]);
            expect(await resolved(page, ['connection/type']), 'connection/type stays kobold after the UI switches to koboldcpp').toEqual(['kobold']);
        } finally {
            await kobold.close();
        }
    });
});
