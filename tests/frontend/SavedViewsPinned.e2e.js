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
 * @param {string} owner
 * @returns {Promise<string[]>}
 */
async function pinnedKeys(page, owner) {
    return page.evaluate(async (owner) => {
        const cache = await import('/scripts/query-result-cache.js');
        const { getCacheUserHandle } = await import('/scripts/character-cache.js');
        cache.setQueryCacheUser(getCacheUserHandle());
        return cache.pinnedQueryCacheKeys(owner);
    }, owner);
}

/** @param {import('@playwright/test').Page} page */
async function openSearchBar(page) {
    if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) await page.locator('.characters-page [data-action="search"]').click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
const row = (page, avatar) => page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);

test.describe('saved view query cache pin', () => {
    test.setTimeout(120000);

    test('pinnedQueryCacheKeys holds the opened view\'s first page until the view is deleted', async ({ page }) => {
        await loadApp(page);
        await openCharactersPage(page);
        const avatar = await createCharacter(page, 'Pinned');

        await openSearchBar(page);
        await page.locator('.characters-page [id$="-character_search_bar"]').fill('Pinned');
        await expect(row(page, avatar)).toBeVisible();
        await page.locator('.characters-page [id$=-character_view_picker]').click();
        await page.locator('.view_picker_save input').fill('Pinned view');
        await page.locator('.view_picker_save .menu_button').click();
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Pinned view');
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).toHaveAttribute('data-view-id', /.+/);
        const id = await page.locator('.characters-page [id$=-character_view_picker]').getAttribute('data-view-id');
        await expect.poll(() => pinnedKeys(page, `view:${id}`)).toHaveLength(1);
        const [key] = await pinnedKeys(page, `view:${id}`);
        expect(key).toContain('Pinned');

        /** @type {(() => void)[]} */
        const waiting = [];
        await page.route('**/api/characters/query', async (route) => {
            if (!route.request().postDataJSON()?.include?.includes('hashes')) return route.continue();
            await new Promise(resolve => waiting.push(resolve));
            await route.continue();
        });
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Pinned view');
        await expect(row(page, avatar)).toBeVisible();
        for (const resolve of waiting.splice(0)) resolve();
        await page.unrouteAll({ behavior: 'ignoreErrors' });

        await page.locator('.characters-page [id$=-character_view_picker]').click();
        const viewRow = page.locator(`.view_picker_popover .view_picker_row[data-view-id="${id}"]`);
        await viewRow.locator('[data-action="delete"]').click();
        await viewRow.locator('.view_picker_confirm').click();
        await expect.poll(() => pinnedKeys(page, `view:${id}`)).toHaveLength(0);
    });
});
