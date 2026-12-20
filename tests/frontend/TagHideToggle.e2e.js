import { chooseTag, openTagManager, tagDetail } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

const SETTINGS_SAVE_SETTLE_MS = 3000;

/** @param {import('@playwright/test').Page} page */
async function loadApp(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        window['__appReady'] = false;
        window['__settingsUpdated'] = 0;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
        eventSource.on(eventTypes.SETTINGS_UPDATED, () => { window['__settingsUpdated']++; });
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
 * @param {string} id
 */
async function createTag(browser, id) {
    const setupContext = await browser.newContext();
    try {
        const setup = await setupContext.newPage();
        await loadApp(setup);
        await api(setup, '/api/tags/create', {
            tag: {
                id, name: id, folder_type: 'NONE', filter_state: 'UNDEFINED', sort_order: 1000,
                is_hidden_on_character_card: false, create_date: Date.now(),
            },
        });
    } finally {
        await setupContext.close();
    }
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @returns {Promise<boolean>}
 */
async function storedHidden(page, id) {
    const { tags } = await api(page, '/api/tags/by-ids', { ids: [id] });
    return tags[0].is_hidden_on_character_card;
}

/** @param {import('@playwright/test').Page} page */
async function openTagManagement(page) {
    await openCharactersPage(page);
    await openTagManager(page);
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {string[]}
 */
function recordWrites(page) {
    /** @type {string[]} */
    const writes = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/tags/edit' || path.startsWith('/api/settings/save')) writes.push(`${path} ${request.postData()}`);
    });
    return writes;
}

test.describe('Manage Tags hide toggle', () => {
    test.setTimeout(180000);

    test('saves with one /api/tags/edit and emits SETTINGS_UPDATED', async ({ browser, page }) => {
        const id = 'hide-stored';
        await createTag(browser, id);
        await loadApp(page);

        await openTagManagement(page);
        await chooseTag(page, id);
        const toggle = tagDetail(page, id).getByRole('switch', { name: 'Show on character cards', exact: true });
        await expect(toggle).toHaveAttribute('aria-checked', 'true');
        await page.waitForTimeout(SETTINGS_SAVE_SETTLE_MS);
        const writes = recordWrites(page);
        const eventsBefore = await page.evaluate(() => window['__settingsUpdated']);

        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
        expect(await storedHidden(page, id)).toBe(true);
        expect(writes).toEqual([`/api/tags/edit ${JSON.stringify({ id, patch: { is_hidden_on_character_card: true } })}`]);
        await expect.poll(() => page.evaluate(() => window['__settingsUpdated'])).toBe(eventsBefore + 1);

        // TODO: a Tags tab restored by the reload takes no input (its list ignores keys and clicks); closed first so the
        // reload opens a new one, until that is found.
        await page.getByRole('tab', { name: 'Tags', exact: true }).getByRole('button', { name: 'Close tab', exact: true }).click();
        await page.reload();
        await loadApp(page);
        await openTagManagement(page);
        await chooseTag(page, id);
        const shown = tagDetail(page, id).getByRole('switch', { name: 'Show on character cards', exact: true });
        await expect(shown).toHaveAttribute('aria-checked', 'false');

        await shown.click();
        await expect(shown).toHaveAttribute('aria-checked', 'true');
        expect(await storedHidden(page, id)).toBe(false);
    });

    test('reverts and reports a toggle the server could not store', async ({ browser, page }) => {
        const id = 'hide-failed';
        await createTag(browser, id);
        await loadApp(page);

        await openTagManagement(page);
        await chooseTag(page, id);
        const toggle = tagDetail(page, id).getByRole('switch', { name: 'Show on character cards', exact: true });
        await expect(toggle).toHaveAttribute('aria-checked', 'true');

        await page.route('**/api/tags/edit', route => route.fulfill({ status: 500, body: '{}' }));
        await toggle.click();
        await expect(page.locator('.toast-error', { hasText: 'Tag could not be saved' })).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-checked', 'true');
        await page.unroute('**/api/tags/edit');
        expect(await storedHidden(page, id)).toBe(false);
        expect(await page.evaluate(async id => (await import('/scripts/tags.js')).tagsStore.getAll().find(tag => tag.id === id).is_hidden_on_character_card, id)).toBe(false);
    });
});
