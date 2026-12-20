import { openTagManager, tagList, tagRow } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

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
    await openCharactersPage(page);
    await openTagManager(page);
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
        await page.getByRole('button', { name: 'Remove unused tags', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Remove unused tags', exact: true }).filter({ hasText: '1 tags are on no character or group.' });
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).toBeHidden();
        expect(writes).toEqual([]);
        await expect(tagList(page)).toBeVisible();
    });

    test('reports partial failure when a later batch fails', async ({ browser, page }) => {
        const id = await withSetupPage(browser, setup => createTag(setup, 'partial'));
        await loadApp(page);
        await openTagManagement(page);
        await expect(tagRow(page, id)).toBeVisible();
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
        await page.getByRole('button', { name: 'Remove unused tags', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Remove unused tags', exact: true });
        await dialog.getByRole('button', { name: 'Remove 501 tags', exact: true }).click();
        await expect(page.locator('.toast-error', { hasText: 'Pruning unused tags failed partway. Some unused tags may remain.' })).toBeVisible();
        await expect(tagRow(page, id)).toHaveCount(0);
        expect(batches).toBe(2);
        expect((await api(page, '/api/tags/by-ids', { ids: [id] })).tags).toEqual([]);
    });

});
