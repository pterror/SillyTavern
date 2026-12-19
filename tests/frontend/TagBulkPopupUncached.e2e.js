import { test, expect } from './fixtures.js';
import { testSetup, cacheCharacters, openCharactersPage } from './frontent-test-utils.js';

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
 * @param {string} id
 * @param {string} name
 */
async function createUncachedTag(page, id, name) {
    await api(page, '/api/tags/create', { tag: { id, name, folder_type: 'NONE', is_hidden_on_character_card: false, create_date: 1 } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} key
 * @returns {Promise<string[]>}
 */
async function serverTagsOf(page, key) {
    return ((await api(page, '/api/tags/for', { ids: [key] }))[key] ?? []).slice().sort();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 */
async function openBulkTagPopup(page, avatars) {
    await openCharactersPage(page);
    await page.evaluate(async (avatars) => {
        const { charactersPageList } = await import('./scripts/characters-page.js');
        await charactersPageList().bulk().bulkTagPopupHandler.show(avatars);
    }, avatars);
}

test.describe('bulkTagPopupHandler on uncached characters', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
        await page.route('**/api/tags/changes', route => route.fulfill({ status: 500 }));
    });

    test('shows, adds and removes shared tags', async ({ page }) => {
        const first = await createUncachedCharacter(page, 'BulkTagA');
        const second = await createUncachedCharacter(page, 'BulkTagB');
        await createUncachedTag(page, 'shared', 'Shared');
        await createUncachedTag(page, 'own', 'Own');
        await createUncachedTag(page, 'added', 'Added');
        await api(page, '/api/tags/assign', { id: first, tagId: 'shared' });
        await api(page, '/api/tags/assign', { id: second, tagId: 'shared' });
        await api(page, '/api/tags/assign', { id: first, tagId: 'own' });

        await openBulkTagPopup(page, [first, second]);
        await expect(page.locator('[id$=-bulk_tags_avatars_block] .avatar')).toHaveCount(2);
        await expect(page.locator('[id$=-bulkTagList] .tag')).toHaveText(['Shared']);

        await page.locator('[id$=-bulkTagInput]').fill('Added');
        await page.locator('.st-autocomplete-menu [role="option"]').getByText('Added', { exact: true }).click();
        await expect.poll(() => serverTagsOf(page, second)).toEqual(['added', 'shared'].sort());
        expect(await serverTagsOf(page, first)).toEqual(['added', 'own', 'shared'].sort());
        await expect(page.locator('[id$=-bulkTagList] .tag')).toHaveCount(2);

        await page.locator('[id$=-bulk_tag_popup_remove_mutual]').click();
        await expect.poll(() => serverTagsOf(page, first)).toEqual(['own']);
        expect(await serverTagsOf(page, second)).toEqual([]);
        await expect(page.locator('[id$=-bulkTagList] .tag')).toHaveCount(0);
    });

    test('tags a cached and an uncached character together', async ({ page }) => {
        const cachedAvatar = await createUncachedCharacter(page, 'BulkTagCached');
        await cacheCharacters(page, [cachedAvatar]);
        const uncachedAvatar = await createUncachedCharacter(page, 'BulkTagMixed');
        await createUncachedTag(page, 'mixed', 'Mixed');

        await openBulkTagPopup(page, [cachedAvatar, uncachedAvatar]);
        await page.locator('[id$=-bulkTagInput]').fill('Mixed');
        await page.locator('.st-autocomplete-menu [role="option"]').getByText('Mixed', { exact: true }).click();
        await expect.poll(() => serverTagsOf(page, uncachedAvatar)).toEqual(['mixed']);
        await expect.poll(() => serverTagsOf(page, cachedAvatar)).toContain('mixed');
        await expect.poll(() => page.evaluate(async (cachedAvatar) => {
            const { charactersStore } = await import('./scripts/character-store.js');
            return charactersStore.get(cachedAvatar).tag_ids;
        }, cachedAvatar)).toContain('mixed');
    });

    test('removes a shared tag and resets tags on the server', async ({ page }) => {
        const first = await createUncachedCharacter(page, 'BulkTagC');
        const second = await createUncachedCharacter(page, 'BulkTagD');
        await createUncachedTag(page, 'x', 'X');
        await createUncachedTag(page, 'y', 'Y');
        for (const key of [first, second]) {
            await api(page, '/api/tags/assign', { id: key, tagId: 'x' });
            await api(page, '/api/tags/assign', { id: key, tagId: 'y' });
        }

        await openBulkTagPopup(page, [first, second]);
        await expect(page.locator('[id$=-bulkTagList] .tag')).toHaveCount(2);

        await page.locator('[id$=-bulkTagList] .tag', { hasText: 'X' }).locator('.tag_remove').click();
        await expect.poll(() => serverTagsOf(page, first)).toEqual(['y']);
        expect(await serverTagsOf(page, second)).toEqual(['y']);
        await expect(page.locator('[id$=-bulkTagList] .tag')).toHaveText(['Y']);

        await page.locator('[id$=-bulk_tag_popup_reset]').click();
        await expect.poll(() => serverTagsOf(page, first)).toEqual([]);
        expect(await serverTagsOf(page, second)).toEqual([]);
    });
});
