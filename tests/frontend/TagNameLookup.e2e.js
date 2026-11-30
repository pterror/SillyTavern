import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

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
 */
async function cutOffTagChanges(page) {
    await page.route('**/api/tags/changes', route => route.fulfill({ status: 500 }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ id: string, name: string }[]} list
 */
async function createUncachedTags(page, list) {
    for (let i = 0; i < list.length; i += 25) {
        await Promise.all(list.slice(i, i + 25).map(({ id, name }) => api(page, '/api/tags/create', {
            tag: { id, name, folder_type: 'NONE', is_hidden_on_character_card: false, create_date: 1 },
        })));
    }
    const cachedCount = await page.evaluate(async ids => (await import('/scripts/tags.js')).tagsStore.getAll().filter(tag => ids.includes(tag.id)).length, list.map(x => x.id));
    expect(cachedCount).toBe(0);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function openNewCharacter(page, name) {
    await openCharacterManagementDrawer(page);
    await page.locator('#rm_button_create').click();
    await page.locator('#character_name_pole').fill(name);
    const created = page.waitForResponse(response => response.url().endsWith('/api/characters/create'));
    await page.locator('#create_button_label').click();
    const avatar = await (await created).text();
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
    await page.locator('#tagInput').waitFor({ state: 'visible', timeout: 10000 });
    return avatar;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @returns {Promise<string[]>}
 */
async function suggestionsFor(page, text) {
    const searched = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tags/query'
        && response.request().postDataJSON()?.filter?.contains === text.trim());
    const lookedUp = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tags/by-names'
        && response.request().postDataJSON()?.names?.[0] === text);
    await expect(async () => {
        await page.locator('#tagInput').fill(text);
        await expect(page.locator('#tagInput')).toHaveValue(text, { timeout: 500 });
    }).toPass({ timeout: 30000 });
    await Promise.all([searched, lookedUp]);
    await page.waitForTimeout(300);
    return page.locator('.st-autocomplete-menu:visible [role="option"]').allInnerTexts();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} key
 * @returns {Promise<string[]>}
 */
async function serverTagsOf(page, key) {
    return (await api(page, '/api/tags/for', { ids: [key] }))[key] ?? [];
}

/**
 * @param {import('@playwright/test').Page} page
 */
function countCreates(page) {
    const sent = [];
    page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/tags/create') sent.push(request.postDataJSON());
    });
    return sent;
}

test.describe('server tag name lookup', () => {
    test.setTimeout(120000);

    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await cutOffTagChanges(page);
    });

    test('suggests an unloaded tag by a substring of its name', async ({ page }) => {
        const avatar = await openNewCharacter(page, 'TagNames');
        await createUncachedTags(page, [{ id: 'zebra', name: 'Zebra Stripes' }]);
        const creates = countCreates(page);

        expect(await suggestionsFor(page, 'bra Stripes')).toEqual(['bra Stripes', 'Zebra Stripes']);

        const assigned = page.waitForRequest(request => request.url().endsWith('/api/tags/assign'));
        await page.locator('.st-autocomplete-menu [role="option"]').getByText('Zebra Stripes', { exact: true }).click();
        expect((await assigned).postDataJSON()).toEqual(expect.objectContaining({ id: avatar, tagId: 'zebra' }));
        await expect.poll(() => serverTagsOf(page, avatar)).toEqual(['zebra']);
        expect(creates).toEqual([]);
    });

    test('suggests the existing tag for a typed name', async ({ page }) => {
        const avatar = await openNewCharacter(page, 'TagNamesExact');
        const name = 'Exact Match';
        await createUncachedTags(page, [{ id: 'exact', name }]);
        const creates = countCreates(page);

        expect(await suggestionsFor(page, name.toLowerCase())).toEqual([name]);
        const assigned = page.waitForResponse(response => response.url().endsWith('/api/tags/assign'));
        await page.locator('.st-autocomplete-menu [role="option"]').getByText(name, { exact: true }).click();
        await assigned;
        await expect(page.locator('#tagList .tag[id="exact"]')).toBeVisible();

        expect(await suggestionsFor(page, name)).toEqual([]);
        expect(await serverTagsOf(page, avatar)).toEqual(['exact']);
        expect(creates).toEqual([]);
    });

    test('reuses existing tags by name when importing card tags', async ({ page }) => {
        const avatar = await openNewCharacter(page, 'TagNamesImport');
        await createUncachedTags(page, [{ id: 'imported', name: 'Imported' }]);
        const creates = countCreates(page);

        const newName = 'Brand New';
        const added = await page.evaluate(async ({ avatar, newName }) => {
            const { importTags, tag_import_setting } = await import('./scripts/tags.js');
            return importTags({ avatar, name: 'x', tags: ['IMPORTED', newName] }, { importSetting: tag_import_setting.ALL, suppressSuccessToast: true });
        }, { avatar, newName });
        expect(added).toBe(true);

        expect(creates.map(body => body.tag.name)).toEqual([newName]);
        expect(creates[0].tag).not.toHaveProperty('sort_order');
        const created = (await api(page, '/api/tags/by-names', { names: [newName] })).tags[0].tag;
        await expect.poll(async () => (await serverTagsOf(page, avatar)).sort()).toEqual(['imported', created.id].sort());
        const pageOrder = await page.evaluate(async id => (await import('/scripts/tags.js')).tagsStore.getAll().find(tag => tag.id === id)?.sort_order, created.id);
        expect(typeof created.sort_order).toBe('number');
        expect(pageOrder).toBe(created.sort_order);
    });

});
