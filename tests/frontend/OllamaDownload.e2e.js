import http from 'node:http';
import { test, expect } from './fixtures.js';
import { connectWith, testSetup } from './frontent-test-utils.js';

/**
 * Mock Ollama server: `/api/tags` lists one model; `/api/pull` bodies are recorded in `pulls`.
 * @returns {Promise<{ url: string, pulls: unknown[], close: () => Promise<void> }>}
 */
function startOllama() {
    /** @type {unknown[]} */
    const pulls = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const path = (req.url ?? '').split('?')[0];
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (path === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'tiny:latest' }] }));
            if (path === '/api/pull') {
                pulls.push(JSON.parse(body));
                return res.end(JSON.stringify({ status: 'success' }));
            }
            res.end('{}');
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            resolve({ url: `http://127.0.0.1:${port}`, pulls, close: () => new Promise(done => server.close(() => done(undefined))) });
        });
    });
}

test('the Connection page\'s Download an Ollama model pulls into the connected Ollama server', async ({ page }) => {
    const ollama = await startOllama();
    try {
        await testSetup.awaitST({ page });
        await connectWith(page, {
            main_api: 'textgenerationwebui',
            'textgenerationwebui_settings.type': 'ollama',
            'textgenerationwebui_settings.server_urls.ollama': ollama.url,
        });
        await page.evaluate(async () => (await import('/ui/entry.js')).newUi().tabs.openPage('settings-connection'));
        const download = page.getByRole('button', { name: 'Download an Ollama model', exact: true });
        await expect(download).toBeVisible();
        await expect(page.getByRole('button', { name: /Tabby/ })).toHaveCount(0);

        const downloaded = page.waitForResponse(response => response.url().endsWith('/api/backends/text-completions/ollama/download'));
        await download.click();
        await page.locator('[data-kit=dialog]').getByLabel('Model tag').fill('llama2:latest');
        await page.locator('[data-kit=dialog]').getByRole('button', { name: 'Download', exact: true }).click();
        expect((await downloaded).ok()).toBe(true);
        expect(ollama.pulls).toEqual([{ name: 'llama2:latest', stream: false }]);
    } finally {
        await ollama.close();
    }
});
