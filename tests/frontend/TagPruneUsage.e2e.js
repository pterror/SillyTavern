import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 */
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
        const text = await response.text();
        try { return JSON.parse(text); } catch { return text; }
    }, { path, body });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createTag(page, name) {
    const id = `tag-prune-${name}`;
    await api(page, '/api/tags/create', {
        tag: {
            id, name, folder_type: 'NONE', filter_state: 'UNDEFINED', sort_order: 1000,
            is_hidden_on_character_card: false, create_date: Date.now(),
        },
    });
    return id;
}

/**
 * @param {import('@playwright/test').Browser} browser
 * @param {(page: import('@playwright/test').Page) => Promise<T>} fn
 * @template T
 */
async function withSetupPage(browser, fn) {
    const context = await browser.newContext();
    try {
        const page = await context.newPage();
        await loadApp(page);
        return await fn(page);
    } finally {
        await context.close();
    }
}

/** @param {import('@playwright/test').Page} page */
async function openTagManagement(page) {
    await openCharacterManagementDrawer(page);
    await page.locator('.rm_tag_filter .manageTags:visible').first().click();
    await page.locator('#tag_view_list .tag_view_prune').waitFor({ state: 'visible', timeout: 10000 });
}

test.describe('tag prune', () => {
    test.setTimeout(180000);

    test('sends no request when prune is cancelled', async ({ page }) => {
        await loadApp(page);
        await openTagManagement(page);
        await page.route('**/api/tags/unused-count', route => route.fulfill({ json: { count: 1 } }));
        const writes = [];
        page.on('request', request => {
            if (new URL(request.url()).pathname === '/api/tags/prune') writes.push(request.postDataJSON());
        });
        await page.locator('#tag_view_list .tag_view_prune').click();
        const dialog = page.locator('dialog.popup', { hasText: 'Prune 1 tags' });
        await expect(dialog).toBeVisible();
        await dialog.locator('.popup-button-cancel').click();
        await expect(dialog).toBeHidden();
        expect(writes).toEqual([]);
        await expect(page.locator('#tag_view_list')).toBeVisible();
    });

    test('reports partial failure when a later batch fails', async ({ browser, page }) => {
        const id = await withSetupPage(browser, setup => createTag(setup, `partial-${Date.now()}`));
        await loadApp(page);
        await openTagManagement(page);
        await expect(page.locator(`#tag_view_list .tag_view_item[id="${id}"]`)).toBeVisible();
        await page.route('**/api/tags/unused-count', route => route.fulfill({ json: { count: 501 } }));
        let batches = 0;
        await page.route('**/api/tags/prune', async route => {
            batches++;
            if (batches > 1) {
                await route.fulfill({ status: 500 });
                return;
            }
            const response = await route.fetch({ url: new URL('/api/tags/delete', route.request().url()).href,
                postData: JSON.stringify({ id, mergeInto: null }) });
            expect(response.ok()).toBe(true);
            await route.fulfill({ json: { deleted: [id], more: true } });
        });
        await page.locator('#tag_view_list .tag_view_prune').click();
        const dialog = page.locator('dialog.popup', { hasText: 'Prune 501 tags' });
        await dialog.locator('.popup-button-ok').click();
        await expect(page.locator('.toast-error', { hasText: 'Pruning unused tags failed partway. Some unused tags may remain.' })).toBeVisible();
        await expect(page.locator(`#tag_view_list .tag_view_item[id="${id}"]`)).toHaveCount(0);
        expect(batches).toBe(2);
        expect((await api(page, '/api/tags/by-ids', { ids: [id] })).tags).toEqual([]);
    });

});
