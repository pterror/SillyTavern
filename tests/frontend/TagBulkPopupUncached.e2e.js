import { test, expect } from './fixtures.js';
import { testSetup, cacheCharacters } from './frontent-test-utils.js';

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
    await page.evaluate(async (avatars) => {
        const { characterGroupOverlay } = await import('./script.js');
        await characterGroupOverlay.bulkTagPopupHandler.show(avatars);
    }, avatars);
}

test.describe('bulk tag popup on unloaded characters', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
        await page.route('**/api/tags/changes', route => route.fulfill({ status: 500 }));
    });

    test('shows, adds and removes shared tags', async ({ page }) => {
        const stamp = `${Date.now()}`;
        const first = await createUncachedCharacter(page, `BulkTagA ${stamp}`);
        const second = await createUncachedCharacter(page, `BulkTagB ${stamp}`);
        await createUncachedTag(page, `shared-${stamp}`, `Shared ${stamp}`);
        await createUncachedTag(page, `own-${stamp}`, `Own ${stamp}`);
        await createUncachedTag(page, `added-${stamp}`, `Added ${stamp}`);
        await api(page, '/api/tags/assign', { id: first, tagId: `shared-${stamp}` });
        await api(page, '/api/tags/assign', { id: second, tagId: `shared-${stamp}` });
        await api(page, '/api/tags/assign', { id: first, tagId: `own-${stamp}` });

        await openBulkTagPopup(page, [first, second]);
        await expect(page.locator('#bulk_tags_avatars_block .avatar')).toHaveCount(2);
        await expect(page.locator('#bulkTagList .tag')).toHaveText([`Shared ${stamp}`]);

        await page.locator('#bulkTagInput').fill(`Added ${stamp}`);
        await page.locator('.st-autocomplete-menu [role="option"]').getByText(`Added ${stamp}`, { exact: true }).click();
        await expect.poll(() => serverTagsOf(page, second)).toEqual([`added-${stamp}`, `shared-${stamp}`].sort());
        expect(await serverTagsOf(page, first)).toEqual([`added-${stamp}`, `own-${stamp}`, `shared-${stamp}`].sort());
        await expect(page.locator('#bulkTagList .tag')).toHaveCount(2);

        await page.locator('#bulk_tag_popup_remove_mutual').click();
        await expect.poll(() => serverTagsOf(page, first)).toEqual([`own-${stamp}`]);
        expect(await serverTagsOf(page, second)).toEqual([]);
        await expect(page.locator('#bulkTagList .tag')).toHaveCount(0);
    });

    test('tags a loaded and an unloaded character together', async ({ page }) => {
        const stamp = `${Date.now()}`;
        const cachedAvatar = await createUncachedCharacter(page, `BulkTagCached ${stamp}`);
        await cacheCharacters(page, [cachedAvatar]);
        const uncachedAvatar = await createUncachedCharacter(page, `BulkTagMixed ${stamp}`);
        await createUncachedTag(page, `mixed-${stamp}`, `Mixed ${stamp}`);

        await openBulkTagPopup(page, [cachedAvatar, uncachedAvatar]);
        await page.locator('#bulkTagInput').fill(`Mixed ${stamp}`);
        await page.locator('.st-autocomplete-menu [role="option"]').getByText(`Mixed ${stamp}`, { exact: true }).click();
        await expect.poll(() => serverTagsOf(page, uncachedAvatar)).toEqual([`mixed-${stamp}`]);
        await expect.poll(() => serverTagsOf(page, cachedAvatar)).toContain(`mixed-${stamp}`);
        await expect.poll(() => page.evaluate(async (cachedAvatar) => {
            const { charactersStore } = await import('./scripts/character-store.js');
            return charactersStore.get(cachedAvatar).tag_ids;
        }, cachedAvatar)).toContain(`mixed-${stamp}`);
    });

    test('removes a shared tag and resets on the server', async ({ page }) => {
        const stamp = `${Date.now()}`;
        const first = await createUncachedCharacter(page, `BulkTagC ${stamp}`);
        const second = await createUncachedCharacter(page, `BulkTagD ${stamp}`);
        await createUncachedTag(page, `x-${stamp}`, `X ${stamp}`);
        await createUncachedTag(page, `y-${stamp}`, `Y ${stamp}`);
        for (const key of [first, second]) {
            await api(page, '/api/tags/assign', { id: key, tagId: `x-${stamp}` });
            await api(page, '/api/tags/assign', { id: key, tagId: `y-${stamp}` });
        }

        await openBulkTagPopup(page, [first, second]);
        await expect(page.locator('#bulkTagList .tag')).toHaveCount(2);

        await page.locator('#bulkTagList .tag', { hasText: `X ${stamp}` }).locator('.tag_remove').click();
        await expect.poll(() => serverTagsOf(page, first)).toEqual([`y-${stamp}`]);
        expect(await serverTagsOf(page, second)).toEqual([`y-${stamp}`]);
        await expect(page.locator('#bulkTagList .tag')).toHaveText([`Y ${stamp}`]);

        await page.locator('#bulk_tag_popup_reset').click();
        await expect.poll(() => serverTagsOf(page, first)).toEqual([]);
        expect(await serverTagsOf(page, second)).toEqual([]);
    });
});
