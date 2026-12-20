import { chooseTag, chooseTagSort, listedTagIds, openTagManager, retype, searchTags, tagDetail, tagList, tagRow } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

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

/**
 * @param {import('@playwright/test').Page} page
 * @param {'manual' | 'alphabetical' | 'by_entries'} mode
 * @param {string} term
 */
async function openTagManagement(page, mode, term) {
    await openCharactersPage(page);
    await openTagManager(page);
    await chooseTagSort(page, mode);
    await searchTags(page, term);
}


/**
 * @param {number} n
 * @returns {string}
 */
const pad = n => String(n).padStart(3, '0');

test.describe('paged Manage Tags', () => {
    test.setTimeout(180000);

    test('loads every tag forward as the list scrolls, in server order, keeping the loaded rows', async ({ browser, page }) => {
        const prefix = 'paged';
        const ids = Array.from({ length: 350 }, (_, i) => `${prefix}-${pad(i)}`);
        await elsewhere(browser, other => createTags(other, ids, 20000));
        await loadApp(page);

        await openTagManagement(page, 'manual', prefix);
        await expect(tagRow(page, ids[0])).toBeVisible();
        // The first page is loaded; the windowed list draws only the rows in view.
        expect(await tagList(page).getByRole('option').count()).toBeLessThan(100);
        await expect.poll(() => listedTagIds(page), { timeout: 60000 }).toEqual(ids);
    });

    test('finds a tag past the first page by search', async ({ browser, page }) => {
        const prefix = 'pages';
        const ids = Array.from({ length: 230 }, (_, i) => `${prefix}-${pad(i)}`);
        const manual = [...ids].reverse();
        const fixture = await elsewhere(browser, async (other) => {
            await createTags(other, manual, 30000);
            const card = await createCharacter(other, 'TagManagePaged');
            await api(other, '/api/tags/assign', { id: card, tagId: ids[200] });
            return { card };
        });
        expect(fixture.card).toBeTruthy();
        await loadApp(page);

        await openTagManagement(page, 'manual', `${prefix}-217`);
        await expect.poll(() => listedTagIds(page)).toEqual([ids[217]]);

        for (const mode of /** @type {const} */ (['manual', 'alphabetical', 'by_entries'])) {
            const responded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tags/query'
                && response.request().postDataJSON()?.filter?.contains === prefix && response.request().postDataJSON()?.sort?.field === mode);
            await chooseTagSort(page, mode);
            await retype(page.getByRole('searchbox', { name: 'Search tags', exact: true }), prefix);
            await responded;
            const { rows } = await api(page, '/api/tags/query', { filter: { contains: prefix }, sort: { field: mode }, pageSize: 100 });
            const pageIds = rows.map(tag => tag.id);
            expect(pageIds.length).toBe(100);
            await expect.poll(async () => (await listedTagIds(page)).slice(0, 100), { message: mode, timeout: 30000 }).toEqual(pageIds);
        }
        expect((await listedTagIds(page))[0]).toBe(ids[200]);
    });

    test('shows server usage counts and updates them on assignment changes', async ({ browser, page }) => {
        const prefix = 'pagec';
        const [a, b] = [`${prefix}-a`, `${prefix}-b`];
        await elsewhere(browser, other => createTags(other, [a, b], 40000));
        await loadApp(page);
        const counter = (/** @type {string} */ id) => tagRow(page, id).locator('[data-part=meta]');

        await page.route('**/api/tags/assignment-changes', route => route.fulfill({ status: 500 }));
        const card = await elsewhere(browser, async (other) => {
            const card = await createCharacter(other, 'TagManagePagedCount');
            await api(other, '/api/tags/assign', { id: card, tagId: a });
            return card;
        });

        await openTagManagement(page, 'manual', prefix);
        await expect(counter(a)).toHaveText('1');
        await expect(counter(b)).toHaveText('0');

        await page.unroute('**/api/tags/assignment-changes');
        await elsewhere(browser, other => api(other, '/api/tags/assign', { id: card, tagId: b }));
        await expect(counter(b)).toHaveText('1', { timeout: 30000 });
    });

    test('inserts a tag created in another tab in sort order', async ({ browser, page }) => {
        const prefix = 'pageo';
        const [a, c] = [`${prefix}-a`, `${prefix}-c`];
        await elsewhere(browser, other => createTags(other, [a, c], 50000));
        await loadApp(page);

        await openTagManagement(page, 'alphabetical', prefix);
        await expect.poll(() => listedTagIds(page)).toEqual([a, c]);

        await elsewhere(browser, other => createTags(other, [`${prefix}-b`], 50010));
        await expect.poll(() => listedTagIds(page), { timeout: 30000 }).toEqual([a, `${prefix}-b`, c]);
    });

    test('pins new tags created with freeName', async ({ browser, page }) => {
        const prefix = 'pagen';
        const [a, b] = [`${prefix}-a`, `${prefix}-b`];
        await elsewhere(browser, other => createTags(other, [a, b], 60000));
        await loadApp(page);

        await openTagManagement(page, 'manual', prefix);
        await expect.poll(() => listedTagIds(page)).toEqual([a, b]);

        /** @type {any[]} */
        const creates = [];
        page.on('request', request => {
            if (new URL(request.url()).pathname === '/api/tags/create') creates.push(request.postDataJSON());
        });
        const newNames = [];
        for (let i = 0; i < 2; i++) {
            await page.getByRole('button', { name: 'New tag', exact: true }).click();
            const kept = tagList(page).getByRole('option').filter({ hasText: 'Kept at the top' });
            await expect(kept).toHaveCount(i + 1, { timeout: 30000 });
            const name = page.getByRole('textbox', { name: 'Name', exact: true });
            await expect(name).toHaveValue(/^New Tag/);
            newNames.push(await name.inputValue());
        }
        expect(creates.map(body => ({ name: body.tag.name, freeName: body.freeName, hasOrder: 'sort_order' in body.tag })))
            .toEqual([{ name: 'New Tag', freeName: true, hasOrder: false }, { name: 'New Tag', freeName: true, hasOrder: false }]);
        expect(newNames[0]).toMatch(/^New Tag( #\d+)?$/);
        expect(newNames[1]).toMatch(/^New Tag #\d+$/);
        expect(newNames[1]).not.toBe(newNames[0]);

        const order = await listedTagIds(page);
        expect(order.slice(2)).toEqual([a, b]);
        const stored = (await api(page, '/api/tags/by-ids', { ids: order.slice(0, 2) })).tags;
        expect(stored.map(tag => tag.name).sort()).toEqual([...newNames].sort());
        expect(stored.every(tag => typeof tag.sort_order === 'number')).toBe(true);

        await retype(page.getByRole('searchbox', { name: 'Search tags', exact: true }), `${prefix}-a`);
        await expect.poll(() => listedTagIds(page)).toEqual([a]);
    });

    test('shows empty, failed and pending states', async ({ browser, page }) => {
        const prefix = 'pagef';
        const [a, b] = [`${prefix}-a`, `${prefix}-b`];
        await elsewhere(browser, other => createTags(other, [a, b], 80000));
        await loadApp(page);
        await openTagManagement(page, 'manual', `${prefix}-nothing-has-this`);
        await expect(page.getByText('No tags match the search.')).toBeVisible();
        await expect.poll(() => listedTagIds(page)).toEqual([]);

        await page.route('**/api/tags/query', route => route.fulfill({ status: 500 }));
        await retype(page.getByRole('searchbox', { name: 'Search tags', exact: true }), prefix);
        await expect(page.getByText('The tags could not be loaded.')).toBeVisible();
        await page.unroute('**/api/tags/query');
        await page.getByRole('button', { name: 'Try again', exact: true }).click();
        await expect.poll(() => listedTagIds(page)).toEqual([a, b]);

        let cutShort = 0;
        await page.route('**/api/tags/query', (route) => {
            cutShort++;
            return route.fulfill({ json: { rows: [], cursor: 'a-cursor-the-server-never-made', more: true, counts: {}, approximate: [] } });
        });
        await retype(page.getByRole('searchbox', { name: 'Search tags', exact: true }), `${prefix}-`);
        await expect(page.getByText('No tag found yet among the ones looked at so far.')).toBeVisible({ timeout: 30000 });
        expect(cutShort).toBe(6);
        await page.waitForTimeout(1500);
        expect(cutShort).toBe(6);
        await page.unroute('**/api/tags/query');
        await page.getByRole('button', { name: 'Keep looking', exact: true }).click();
        await expect.poll(() => listedTagIds(page), { timeout: 30000 }).toEqual([a, b]);
    });

    test('keeps a renamed tag in view', async ({ browser, page }) => {
        const prefix = 'pager';
        const ids = Array.from({ length: 130 }, (_, i) => `${prefix}-${pad(i)}`);
        await elsewhere(browser, other => createTags(other, ids, 70000));
        await loadApp(page);

        await openTagManagement(page, 'alphabetical', prefix);
        await expect(tagRow(page, ids[0])).toBeVisible();
        await expect(tagRow(page, ids[129])).toHaveCount(0);

        await chooseTag(page, ids[0]);
        const name = tagDetail(page, ids[0]).getByRole('textbox', { name: 'Name', exact: true });
        await retype(name, 'zzzz renamed');
        await name.press('Enter');

        await expect(tagRow(page, ids[0])).toContainText('Kept at the top', { timeout: 30000 });
        await expect(tagRow(page, ids[0]).locator('[data-part=title]')).toHaveText('zzzz renamed');
        expect((await listedTagIds(page)).slice(0, 2)).toEqual([ids[0], ids[1]]);
        expect((await api(page, '/api/tags/by-ids', { ids: [ids[0]] })).tags[0].name).toBe('zzzz renamed');
    });
});
