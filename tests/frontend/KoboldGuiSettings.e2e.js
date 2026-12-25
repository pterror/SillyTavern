import http from 'node:http';
import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * Mock KoboldAI server: answers /api/v1/generate and records each request body in `generations`.
 * @returns {Promise<{ url: string, generations: any[], close: () => Promise<void> }>}
 */
function startKobold() {
    /** @type {any[]} */
    const generations = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            const path = (req.url ?? '').split('?')[0];
            if (path === '/api/v1/generate') {
                generations.push(JSON.parse(body));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ results: [{ text: 'A reply.' }] }));
            }
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            resolve({ url: `http://127.0.0.1:${port}/api`, generations, close: () => new Promise(done => server.close(() => done(undefined))) });
        });
    });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function stored(page) {
    return page.evaluate(async () => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const { settings } = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
        return JSON.parse(settings);
    });
}

test('kai_settings.gui_settings: #kobold_gui_settings disables samplers, persists, and drops sampler fields from /api/v1/generate', async ({ page }) => {
    const kobold = await startKobold();
    try {
        await testSetup.awaitST({ page });
        await page.evaluate(async (url) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const keys = { main_api: 'kobold', 'kai_settings.api_server': url, 'kai_settings.gui_settings': false };
            const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
            if (!response.ok) throw new Error(`save-partial: ${response.status}`);
        }, kobold.url);
        await page.reload();
        await testSetup.awaitST({ page });
        await page.locator('#ai-config-button .drawer-toggle').click();
        const gui = page.locator('#kobold_gui_settings');
        await expect(gui).toBeVisible();
        await expect(gui).not.toBeChecked();
        await expect(page.locator('#temp')).toBeEnabled();

        await gui.check();
        await expect(page.locator('#temp')).toBeDisabled();
        await expect(page.locator('#grammar')).toBeDisabled();
        await expect.poll(async () => (await stored(page)).kai_settings?.gui_settings).toBe(true);

        await page.reload();
        await testSetup.awaitST({ page });
        await expect(page.locator('#kobold_gui_settings')).toBeChecked();
        await expect(page.locator('#temp')).toBeDisabled();

        const generate = () => page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/generation/raw', { method: 'POST', headers, body: JSON.stringify({ prompt: 'Hello', instruct: false }) });
            return response.status;
        });
        expect(await generate()).toBe(200);
        expect(kobold.generations.at(-1)).not.toHaveProperty('temperature');
        expect(kobold.generations.at(-1)).not.toHaveProperty('rep_pen');

        await page.locator('#ai-config-button .drawer-toggle').click();
        await page.locator('#kobold_gui_settings').uncheck();
        await expect(page.locator('#temp')).toBeEnabled();
        await expect.poll(async () => (await stored(page)).kai_settings?.gui_settings).toBe(false);
        expect(await generate()).toBe(200);
        expect(kobold.generations.at(-1)).toHaveProperty('temperature');
    } finally {
        await kobold.close();
    }
});
