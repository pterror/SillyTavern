import http from 'node:http';
import { test, expect } from './fixtures.js';
import { beginWith, connectWith, messagesIn, say, setTextStreaming, storedLine, testSetup } from './frontent-test-utils.js';
import { createCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const MODEL = 'reply-model-backend-model';

/**
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
function startCompletionsServer() {
    const server = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
            const json = (/** @type {any} */ value) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            const path = (req.url ?? '').split('?')[0];
            if (path === '/v1/models') return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] });
            if (path === '/v1/completions') return json({ choices: [{ text: 'A reply.', index: 0, finish_reason: 'stop' }], model: MODEL });
            // KoboldCpp identifies itself here; without this the server is detected as KoboldAI Classic.
            if (path === '/api/extra/version') return json({ result: 'KoboldCpp', version: '1.70' });
            if (path === '/api/v1/model') return json({ result: MODEL });
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise(done => server.close(() => done(undefined))) });
        });
    });
}

for (const type of ['koboldcpp', 'generic']) {
    test(`textgenerationwebui ${type}: stores the backend model in reply extra.model`, async ({ page }) => {
        test.setTimeout(90000);
        const mock = await startCompletionsServer();
        try {
            await testSetup.awaitST({ page });
            await connectWith(page, {
                main_api: 'textgenerationwebui',
                'textgenerationwebui_settings.type': type,
                [`textgenerationwebui_settings.server_urls.${type}`]: mock.url,
            });
            await setTextStreaming(page, false);
            // @ts-ignore
            await expect.poll(() => page.evaluate(() => stTest.context().onlineStatus), { timeout: 15000 }).toBe(MODEL);

            const character = await createCharacter(page, `ReplyModel-${type}`);
            await beginWith(page, [character]);
            await say(page, 'Question');
            await expect(messagesIn(page).last()).toContainText('A reply.', { timeout: 30000 });
            await expect.poll(async () => (await storedLine(page, character)).at(-1)?.extra).toMatchObject({ api: type, model: MODEL });
        } finally {
            await mock.close();
        }
    });
}
