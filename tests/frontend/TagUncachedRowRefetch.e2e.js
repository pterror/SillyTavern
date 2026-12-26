import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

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
 * @param {string} path
 * @param {object} [body]
 */
async function api(page, path, body = {}) {
    return page.evaluate(async ({ path, body }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`${path} -> ${response.status}`);
        return response.json();
    }, { path, body });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createUncachedCharacter(page, name) {
    return page.evaluate(async (name) => {
        const { getRequestHeaders } = await import('./script.js');
        const form = new FormData();
        form.set('ch_name', name);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.json()).character;
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @param {string} name
 */
async function createTag(page, id, name) {
    await api(page, '/api/tags/create', { tag: { id, name, folder_type: 'NONE', is_hidden_on_character_card: false, create_date: 1 } });
}

async function takeInEntityTagChanges(page) {
    await page.evaluate(async () => {
        const { onEntityTagsChanged } = await import('./scripts/tags.js');
        onEntityTagsChanged();
    });
}

test.describe('character row with an uncached tag', () => {
    test('fetches the tag via /api/tags/by-ids and shows it', async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
        await page.route('**/api/tags/changes', route => route.fulfill({ status: 500 }));
        const avatar = await createUncachedCharacter(page, '0000 TagRowDefinition');
        await createTag(page, 'uncached', 'Uncached');
        await api(page, '/api/tags/assign', { id: avatar, tagId: 'uncached' });
        const cachedTag = await page.evaluate(async (id) => {
            const { tagsStore } = await import('./scripts/tags.js');
            return tagsStore.has(id);
        }, 'uncached');
        expect(cachedTag).toBe(false);

        const byIdsRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/tags/by-ids'
            && request.postDataJSON()?.ids?.includes('uncached'));
        await openCharactersPage(page);
        await page.evaluate(async () => {
            const { printCharactersDebounced } = await import('./scripts/character-list.js');
            printCharactersDebounced();
        });
        await byIdsRequest;
        const row = page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);
        await expect(row.locator('.tag')).toHaveText(['Uncached']);
    });
});

test.describe('uncached character row', () => {
    test('shows tags assigned or merged elsewhere', async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
        const name = '0000 TagRowUncached';
        const avatar = await createUncachedCharacter(page, name);

        await openCharactersPage(page);
        await page.evaluate(async () => {
            const { printCharactersDebounced } = await import('./scripts/character-list.js');
            printCharactersDebounced();
        });
        const row = page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);
        await expect(row).toBeVisible();
        const isCached = await page.evaluate(async (avatar) => {
            const { charactersStore } = await import('./scripts/character-store.js');
            return charactersStore.has(avatar);
        }, avatar);
        expect(isCached).toBe(false);

        await createTag(page, 'rowtag', 'RowTag');
        await createTag(page, 'target', 'Target');
        await api(page, '/api/tags/assign', { id: avatar, tagId: 'rowtag' });
        await takeInEntityTagChanges(page);
        await expect(row.locator('.tag')).toHaveText(['RowTag']);

        await api(page, '/api/tags/delete', { id: 'rowtag', mergeInto: 'target' });
        await page.evaluate(async () => {
            const { onTagsChanged } = await import('./scripts/tags.js');
            onTagsChanged();
        });
        await expect(row.locator('.tag')).toHaveText(['Target']);
    });
});
