import http from 'node:http';
import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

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

test('ollama/download: pulls from the edited #ollama_api_url_text before it is saved', async ({ page }) => {
    const ollama = await startOllama();
    try {
        await testSetup.awaitST({ page });
        await page.locator('#API-status-top').click();
        await page.locator('#main_api').waitFor({ state: 'visible' });
        await page.selectOption('#main_api', 'textgenerationwebui', { force: true });
        await page.locator('#textgen_type').selectOption('ollama');
        await page.locator('#ollama_api_url_text').fill(ollama.url);
        await page.locator('#ollama_api_url_text').blur();

        const downloaded = page.waitForResponse(response => response.url().endsWith('/api/backends/text-completions/ollama/download'));
        await page.locator('#ollama_download_model').click();
        await page.locator('dialog[open] .popup-input').fill('llama2:latest');
        await page.locator('dialog[open] .popup-button-ok').click();
        expect((await downloaded).ok()).toBe(true);
        expect(ollama.pulls).toEqual([{ name: 'llama2:latest', stream: false }]);
    } finally {
        await ollama.close();
    }
});
