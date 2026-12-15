import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, stateViewSettings } from './frontent-test-utils.js';

const BAR = '#rm_characters_block .rm_tag_filter';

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
 * @param {import('@playwright/test').Browser} browser
 * @param {(page: import('@playwright/test').Page) => Promise<T>} work
 * @returns {Promise<T>}
 * @template T
 */
async function elsewhere(browser, work) {
    const context = await browser.newContext();
    try {
        const other = await context.newPage();
        await loadApp(other);
        return await work(other);
    } finally {
        await context.close();
    }
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} ids
 * @param {number} firstSortOrder
 */
async function createTags(page, ids, firstSortOrder) {
    await page.evaluate(async ({ ids, firstSortOrder }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        for (let i = 0; i < ids.length; i += 25) {
            await Promise.all(ids.slice(i, i + 25).map(async (id, j) => {
                const tag = {
                    id, name: id, folder_type: 'NONE', sort_order: firstSortOrder + i + j,
                    is_hidden_on_character_card: false, create_date: Date.now(),
                };
                const response = await fetch('/api/tags/create', { method: 'POST', headers, body: JSON.stringify({ tag }) });
                if (!response.ok) throw new Error(`create ${id} -> ${response.status}`);
            }));
        }
    }, { ids, firstSortOrder });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createCharacter(page, name) {
    return page.evaluate(async (name) => {
        const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.append('ch_name', name);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create -> ${response.status}`);
        return response.text();
    }, name);
}

/** ahead of the seed's tags */
const LEADING_SORT_ORDER = -1000;

/**
 * @param {import('@playwright/test').Page} page
 */
async function openBar(page) {
    await openCharacterManagementDrawer(page);
    const toggle = page.locator(`${BAR} .showTagList`);
    await toggle.waitFor({ state: 'visible', timeout: 10000 });
    if (!(await toggle.evaluate(el => el.classList.contains('selected')))) await toggle.click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
function pill(page, id) {
    return page.locator(`${BAR} .tag[id="${id}"]`);
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
function pillOrder(page) {
    return page.locator(`${BAR} .tag:not(.actionable):not(.placeholder-expander)`).evaluateAll(pills => pills.map(el => el.id));
}

/**
 * A tag's filter state as a list's tag filters keep it: 'SELECTED', 'EXCLUDED', or null for none.
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @param {string} [setting]
 */
function stored(page, id, setting = 'character_list/tag_filters') {
    return page.evaluate(([id, setting]) => {
        const filters = window['stTest'].context().viewStore.get(setting) ?? { selected: [], excluded: [] };
        return filters.selected.includes(id) ? 'SELECTED' : filters.excluded.includes(id) ? 'EXCLUDED' : null;
    }, [id, setting]);
}

/**
 * @param {number} n
 * @returns {string}
 */
const pad = n => String(n).padStart(3, '0');

test.describe('tag filter bar', () => {
    test.setTimeout(180000);

    test('shows used tags and hides unused ones', async ({ browser, page }) => {
        const [used, unused] = ['bar-used', 'bar-unused'];
        await elsewhere(browser, async (other) => {
            await createTags(other, [used, unused], LEADING_SORT_ORDER);
            const card = await createCharacter(other, 'TagFilterBar');
            await api(other, '/api/tags/assign', { id: card, tagId: used });
        });
        const usageRequests = [];
        page.on('request', request => {
            if (new URL(request.url()).pathname === '/api/tags/usage') usageRequests.push(request.url());
        });
        await loadApp(page);

        await openBar(page);
        await expect(pill(page, used)).toBeVisible();
        await expect(pill(page, unused)).toHaveCount(0);
        expect(usageRequests).toEqual([]);
    });

    test('shows a tag used in another tab without refetching unchanged pages', async ({ browser, page }) => {
        const [a, b] = ['bar-live-a', 'bar-live-b'];
        const card = await elsewhere(browser, async (other) => {
            await createTags(other, [a, b], LEADING_SORT_ORDER);
            const card = await createCharacter(other, 'TagFilterBarLive');
            await api(other, '/api/tags/assign', { id: card, tagId: a });
            return card;
        });
        await loadApp(page);
        await openBar(page);
        await expect(pill(page, a)).toBeVisible();
        await expect(pill(page, b)).toHaveCount(0);

        await elsewhere(browser, other => api(other, '/api/tags/assign', { id: card, tagId: b }));
        await expect(pill(page, b)).toBeVisible({ timeout: 30000 });
        expect((await pillOrder(page)).slice(0, 2)).toEqual([a, b]);

        const reread = page.waitForResponse(async (response) => {
            if (new URL(response.url()).pathname !== '/api/tags/query') return false;
            const queryBody = response.request().postDataJSON();
            return queryBody?.filter?.used === true && typeof queryBody.ifHash === 'string' && queryBody.ifHash.length > 0;
        }, { timeout: 30000 });
        const other = await elsewhere(browser, async (other) => {
            const second = await createCharacter(other, 'TagFilterBarLive2');
            await api(other, '/api/tags/assign', { id: second, tagId: b });
            return second;
        });
        expect(other).toBeTruthy();
        expect(await (await reread).json()).toEqual({ unchanged: true, hash: expect.any(String), nameStyles: expect.any(Object) });
    });

    test('reaches every used tag in server order', async ({ browser, page }) => {
        const ids = Array.from({ length: 60 }, (_, i) => `bar-more-${pad(i)}`);
        await elsewhere(browser, async (other) => {
            await createTags(other, ids, LEADING_SORT_ORDER);
            const card = await createCharacter(other, 'TagFilterBarMore');
            for (const tagId of ids) await api(other, '/api/tags/assign', { id: card, tagId });
        });
        await loadApp(page);
        await openBar(page);

        await expect(pill(page, ids[0])).toBeVisible();
        expect(await pillOrder(page)).toEqual(ids.slice(0, 50));

        await page.locator(`${BAR} .placeholder-expander`).click();
        await expect(pill(page, ids[59])).toBeVisible();
        expect((await pillOrder(page)).slice(0, 60)).toEqual(ids);
    });

    test('keeps a saved filter when fetches fail', async ({ browser, page }) => {
        const [used, unused] = ['bar-fail-used', 'bar-fail-unused'];
        await elsewhere(browser, async (other) => {
            await createTags(other, [used, unused], LEADING_SORT_ORDER);
            const card = await createCharacter(other, 'TagFilterBarFail');
            await api(other, '/api/tags/assign', { id: card, tagId: used });
        });
        await loadApp(page);
        await stateViewSettings(page, { 'character_list/tag_filters': { selected: [used], excluded: [unused] } });

        const failing = ['**/api/tags/query', '**/api/tags/by-ids'];
        for (const url of failing) await page.route(url, route => route.fulfill({ status: 500 }));
        await page.reload();
        await loadApp(page);
        await openBar(page);

        await expect(page.locator(`${BAR} .placeholder-expander`)).toContainText('could not be loaded');
        await expect(pill(page, used)).toHaveClass(/selected/);
        await expect(pill(page, unused)).toHaveClass(/excluded/);
        expect(await stored(page, used)).toBe('SELECTED');
        expect(await stored(page, unused)).toBe('EXCLUDED');

        for (const url of failing) await page.unroute(url);
        await page.locator(`${BAR} .placeholder-expander`).click();
        await expect(page.locator(`${BAR} .placeholder-expander`, { hasText: 'could not be loaded' })).toHaveCount(0);
        await expect(pill(page, used)).toHaveClass(/selected/);
        await expect(pill(page, unused)).toHaveClass(/excluded/);
        expect(await stored(page, unused)).toBe('EXCLUDED');

        await page.locator(`${BAR} .clearAllFilters`).click();
        await expect(pill(page, used)).not.toHaveClass(/selected/);
        await expect.poll(() => stored(page, unused)).toBeNull();
    });

    test('removes a saved filter on a deleted tag with a warning', async ({ browser, page }) => {
        const [kept, deleted] = ['bar-gone-kept', 'bar-gone-deleted'];
        await elsewhere(browser, other => createTags(other, [kept, deleted], LEADING_SORT_ORDER));
        await loadApp(page);
        await openBar(page);

        await stateViewSettings(page, {
            'character_list/tag_filters': { selected: [deleted, kept], excluded: [] },
            'group_candidates/tag_filters': { selected: [], excluded: ['never-existed'] },
        });
        await page.goto('about:blank');
        await elsewhere(browser, other => api(other, '/api/tags/delete', { id: deleted, mergeInto: null }));

        await loadApp(page);
        await openBar(page);
        const warning = page.locator('.toast-warning', { hasText: 'Tag filters removed' });
        await expect(warning).toContainText('a removed tag, which filtered the character list');
        await expect(warning).toContainText('a removed tag, which filtered the characters to add to a group');
        expect(await stored(page, deleted)).toBeNull();
        expect(await stored(page, 'never-existed', 'group_candidates/tag_filters')).toBeNull();
        expect(await stored(page, kept)).toBe('SELECTED');
        await expect(pill(page, kept)).toHaveClass(/selected/);
        await expect(pill(page, deleted)).toHaveCount(0);
    });

    test('opens and closes a folder whose tag is not rendered', async ({ browser, page }) => {
        const ids = Array.from({ length: 51 }, (_, i) => `bar-folder-${pad(i)}`);
        const folder = 'bar-folder';
        const card = await elsewhere(browser, async (other) => {
            const first = LEADING_SORT_ORDER;
            await createTags(other, ids, first);
            await other.evaluate(async ({ folder, sort_order }) => {
                const headers = window['stTest'].context().getRequestHeaders();
                const tag = { id: folder, name: folder, folder_type: 'OPEN', sort_order, is_hidden_on_character_card: false, create_date: Date.now() };
                const response = await fetch('/api/tags/create', { method: 'POST', headers, body: JSON.stringify({ tag }) });
                if (!response.ok) throw new Error(`create -> ${response.status}`);
            }, { folder, sort_order: first + 100 });
            const card = await createCharacter(other, 'TagFilterBarFolder');
            for (const tagId of [...ids, folder]) await api(other, '/api/tags/assign', { id: card, tagId });
            return card;
        });
        await loadApp(page);
        await openBar(page);
        await expect(pill(page, ids[0])).toBeVisible();
        await expect(pill(page, folder)).toHaveCount(0);

        await page.evaluate(async folder => (await import('/scripts/tags.js')).chooseBogusFolder($('#rm_characters_block .rm_tag_filter'), folder), folder);
        await expect(pill(page, folder)).toHaveClass(/selected/);
        await expect(page.locator(`#rm_characters_block .rm_tag_bogus_drilldown .tag[id="${folder}"]`)).toBeVisible();
        await expect(page.locator(`#rm_print_characters_block .character_select[data-avatar="${card}"]`)).toBeVisible();
        expect(await stored(page, folder)).toBe('SELECTED');

        await page.evaluate(async () => (await import('/scripts/tags.js')).chooseBogusFolder($('#rm_characters_block .rm_tag_filter'), 'back'));
        await expect(page.locator(`#rm_characters_block .rm_tag_bogus_drilldown .tag[id="${folder}"]`)).toHaveCount(0);
        await expect.poll(() => stored(page, folder)).toBeNull();
    });
});
