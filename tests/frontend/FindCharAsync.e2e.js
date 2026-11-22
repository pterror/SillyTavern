import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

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
    const isCached = await page.evaluate(async (avatar) => {
        const { charactersStore } = await import('./scripts/character-store.js');
        return charactersStore.has(avatar);
    }, avatar);
    expect(isCached).toBe(false);
    return avatar;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} command
 * @returns {Promise<string>}
 */
async function run(page, command) {
    return page.evaluate(async (command) => (await window['stTest'].context().executeSlashCommandsWithOptions(command)).pipe, command);
}

test.describe('findCharAsync', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
    });

    test('finds an uncached character by name and avatar key with /char-find', async ({ page }) => {
        const stamp = `${Date.now()}`;
        const name = `FindCharUncached ${stamp}`;
        const avatar = await createUncachedCharacter(page, name);

        expect(await run(page, `/char-find "${name.toUpperCase()}"`)).toBe(avatar);
        expect(await run(page, `/char-find "${avatar}"`)).toBe(avatar);
        expect(await run(page, `/char-find "FindCharNobody ${stamp}"`)).toBe('');
    });

    test('warns on a shared name and returns the first match', async ({ page }) => {
        const stamp = `${Date.now()}`;
        const name = `FindCharTwin ${stamp}`;
        const first = await createUncachedCharacter(page, name);
        const second = await createUncachedCharacter(page, name);
        const expected = [first, second].sort()[0];

        expect(await run(page, `/char-find "${name}"`)).toBe(expected);
        await expect(page.locator('.toast-warning', { hasText: 'Multiple characters found' })).toBeVisible();
    });
});
