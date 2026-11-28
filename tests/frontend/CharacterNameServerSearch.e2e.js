import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @param {import('@playwright/test').Page} page */
async function loadApp(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createUncachedCharacter(page, name) {
    const avatar = await page.evaluate(async (name) => {
        const { getRequestHeaders } = await import('./script.js');
        const form = new FormData();
        form.set('ch_name', name);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, name);
    expect(await page.evaluate(async (avatar) => {
        const { charactersStore } = await import('./scripts/character-store.js');
        return charactersStore.has(avatar);
    }, avatar)).toBe(false);
    await expect.poll(() => page.evaluate(async ({ name }) => {
        const { getRequestHeaders } = await import('./script.js');
        const response = await fetch('/api/characters/query', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ filter: { search: name }, sort: { field: 'search' }, page: 1, pageSize: 10, include: ['rows'] }),
        });
        const body = await response.json();
        return (body.rows ?? []).map(row => row.avatar);
    }, { name }), { timeout: 15000 }).toContain(avatar);
    return avatar;
}

test.describe('server character name search', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
    });

    test('suggests a character not loaded on the page', async ({ page }) => {
        const name = 'Autocompletee';
        await createUncachedCharacter(page, name);
        const input = chatBox(page);
        await input.click();
        await input.pressSequentially('/char-find Autocomplet');
        await input.press('Control+Space');
        await expect(page.locator('#chat_box .cm-tooltip-autocomplete li', { hasText: name })).toBeVisible();
    });

});
