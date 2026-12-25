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
        return (await response.json()).character;
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} term
 */
async function setSearchTerm(page, term) {
    if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) {
        await page.locator('.characters-page [data-action="search"]').click();
    }
    await page.locator('.characters-page [id$="-character_search_bar"]').fill(term);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
const rowName = (page, avatar) => page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"] .ch_name`);

/**
 * @param {import('@playwright/test').Page} page
 */
async function holdPageQueries(page) {
    /** @type {(() => void)[]} */
    const waiting = [];
    /** @type {{ search: string | undefined, token: boolean }[]} */
    const seen = [];
    await page.route('**/api/characters/query', async (route) => {
        const body = route.request().postDataJSON();
        if (!body?.include?.includes('hashes')) return route.continue();
        seen.push({ search: body.filter?.search, token: typeof body.ifToken === 'string' });
        await new Promise(resolve => waiting.push(resolve));
        await route.continue();
    });
    return { seen, release: () => { for (const resolve of waiting.splice(0)) resolve(); } };
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} term
 */
async function waitForCachedPage(page, term) {
    await expect.poll(() => page.evaluate(async (term) => {
        const { localforage } = await import('/lib.js');
        const { getCurrentUserHandle } = await import('/scripts/user.js');
        const store = localforage.createInstance({ name: `SillyTavern_QueryCache_${getCurrentUserHandle()}` });
        return (await store.keys()).some(key => key.includes(term));
    }, term)).toBe(true);
}

test.describe('query-result-cache characters page', () => {
    test.setTimeout(120000);

    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await openCharactersPage(page);
    });

    test('shows the cached page, then rerenders when /api/characters/query returns a changed one', async ({ page }) => {
        const first = await createCharacter(page, 'Swap First');
        await setSearchTerm(page, 'Swap');
        await expect(rowName(page, first)).toHaveText('Swap First');
        await waitForCachedPage(page, 'Swap');

        const headers = await page.evaluate(() => window['stTest'].context().getRequestHeaders({ omitContentType: true }));
        const origin = new URL(page.url()).origin;
        await page.goto('about:blank');
        const created = await page.context().request.post(`${origin}/api/characters/create`, { headers, multipart: { ch_name: 'Swap Later' } });
        expect(created.ok()).toBe(true);
        const later = (await created.json()).character;

        const held = await holdPageQueries(page);
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await expect(rowName(page, first)).toHaveText('Swap First');
        await expect(rowName(page, later)).toHaveCount(0);
        held.release();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await expect(rowName(page, later)).toHaveText('Swap Later');
        await expect(rowName(page, first)).toHaveText('Swap First');
    });
});
