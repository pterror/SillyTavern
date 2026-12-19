import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const serverHistory = page => page.evaluate(async () => {
    // @ts-ignore
    const headers = stTest.context().getRequestHeaders();
    return (await (await fetch('/api/settings/servers', { method: 'POST', headers, body: '{}' })).json()).servers;
});

/** @param {import('@playwright/test').Page} page */
async function openTextCompletion(page) {
    if (!(await page.locator('#main_api').isVisible())) {
        await page.locator('#API-status-top').click();
        await page.locator('#main_api').waitFor({ state: 'visible' });
    }
    await page.selectOption('#main_api', 'textgenerationwebui', { force: true });
    await page.locator('#textgen_type').selectOption('ooba');
}

test.describe('server history', () => {
    test.beforeEach(testSetup.awaitST);

    test('records the connected URL in /api/settings/servers and offers it in the autocomplete after reload', async ({ page }) => {
        const url = 'http://127.0.0.1:9/history-check';
        await openTextCompletion(page);
        await page.locator('#textgenerationwebui_api_url_text').fill(url);
        await page.locator('#textgenerationwebui_api_url_text').blur();
        await page.locator('#api_button_textgenerationwebui').click();
        await expect.poll(async () => (await serverHistory(page)).filter(server => server.url === url).map(server => server.label)).toEqual(['ooba_blocking']);

        await page.reload();
        await openTextCompletion(page);
        await page.locator('#textgenerationwebui_api_url_text').fill('');
        await page.locator('#textgenerationwebui_api_url_text').focus();
        await expect(page.locator('.ui-autocomplete:visible li', { hasText: url })).toHaveCount(1);
    });
});
