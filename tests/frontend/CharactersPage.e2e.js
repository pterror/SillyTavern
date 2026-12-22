import { test, expect } from './fixtures.js';
import { testSetup, windowTabs, fromTabMenu } from './frontent-test-utils.js';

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
 * @param {object} body
 */
async function api(page, path, body) {
    return page.evaluate(async ({ path, body }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`${path} -> ${response.status}`);
        return response.text();
    }, { path, body });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 * @returns {Promise<string[]>} their avatars
 */
async function createCharacters(page, names) {
    return page.evaluate(async (names) => {
        const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
        const avatars = [];
        for (const name of names) {
            const form = new FormData();
            form.append('ch_name', name);
            const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
            if (!response.ok) throw new Error(`create -> ${response.status}`);
            avatars.push(await response.text());
        }
        return avatars;
    }, names);
}

/**
 * @param {string} prefix
 * @param {number} count
 */
const numbered = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix} ${String(i + 1).padStart(2, '0')}`);

/** @param {import('@playwright/test').Page} page */
const shown = page => page.locator('#tab_strip .page-tab[data-page="characters"]:not([hidden]) .characters-page');
/** @param {import('@playwright/test').Page} page */
const rightTabs = page => windowTabs(page).filter({ hasText: 'Characters' });
/** @param {import('@playwright/test').Locator} tab */
const rows = tab => tab.locator('.characters-page-rows .character_select');
/**
 * @param {import('@playwright/test').Locator} tab
 * @param {string} avatar
 */
const row = (tab, avatar) => tab.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);
/** @param {import('@playwright/test').Locator} tab */
const searchBar = tab => tab.locator('[id$="-character_search_bar"]');
/** @param {import('@playwright/test').Locator} tab */
const pageNav = tab => tab.locator('.characters-page-pagination .paginationjs-nav');

/** @param {import('@playwright/test').Page} page */
async function openFromRail(page) {
    await page.locator('#rail [data-command="page.open.characters"]').click();
    await expect(shown(page)).toBeVisible();
    await expect(rows(shown(page)).first()).toBeVisible();
}

/**
 * @param {import('@playwright/test').Locator} tab
 * @param {string} text
 */
async function search(tab, text) {
    if (!(await searchBar(tab).isVisible())) await tab.locator('[data-action="search"]').click();
    await searchBar(tab).fill(text);
    const prefix = String(await searchBar(tab).getAttribute('id')).replace(/-character_search_bar$/, '');
    // Search is debounced; a page turn before it applies gets reset.
    await expect.poll(() => tab.page().evaluate(async ({ prefix, text }) => {
        const { characterLists } = await import('/scripts/character-list.js');
        const list = characterLists().find(each => each.idPrefix === prefix);
        return list?.getView().text === text && list.pageContext().queryKey.includes(JSON.stringify(text));
    }, { prefix, text })).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} tab
 * @param {string} size
 */
async function pageSize(page, tab, size) {
    await tab.locator('[id$="-character-page-size"]').click();
    await page.getByRole('option', { name: size, exact: true }).click();
    await expect(tab.locator('[id$="-character-page-size"]')).toContainText(size);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} tab
 * @param {string} label
 */
async function sortBy(page, tab, label) {
    await tab.locator('[id$="-character_sort_order"]').click();
    await page.getByRole('option', { name: label, exact: true }).click();
    await expect(tab.locator('[id$="-character_sort_order"]')).toContainText(label);
}

/**
 * Runs 'Open another tab of this page' from the last Characters tab's menu.
 * @param {import('@playwright/test').Page} page
 */
async function openAnother(page) {
    await fromTabMenu(page, rightTabs(page).last(), 'Open another tab of this page');
}

test.describe('Characters page', () => {
    test.setTimeout(120000);
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
    });

    test('opens from #rail into the focused group with characters.* commands', async ({ page }) => {
        const [avatar] = await createCharacters(page, ['Railway']);
        await openFromRail(page);
        await expect(rightTabs(page)).toHaveCount(1);
        await expect(rightTabs(page).first()).toContainText('Characters');
        // characters.* header commands are available while the page is shown.
        const ids = ['create', 'import', 'externalImport', 'newGroup', 'tags', 'search', 'grid'].map(id => `characters.${id}`);
        expect(await page.evaluate(async (ids) => {
            const { newUi } = await import('/scripts/new-ui-page.js');
            const available = new Set(newUi().commands.available().map(command => command.id));
            return ids.filter(id => !available.has(id));
        }, ids)).toEqual([]);
        await page.evaluate(async () => {
            const { newUi } = await import('/scripts/new-ui-page.js');
            newUi().commands.available().find(command => command.id === 'characters.search')?.run(new Event('test'));
        });
        await expect(searchBar(shown(page))).toBeVisible();
        await search(shown(page), 'Railway');
        await expect(rows(shown(page))).toHaveCount(1);
        await expect(row(shown(page), avatar)).toBeVisible();
    });

    test('Open another tab copies search, sort and page size but not bulk selection', async ({ page }) => {
        const avatars = await createCharacters(page, numbered('Copied', 12));
        await openFromRail(page);
        const first = shown(page);
        await search(first, 'Copied');
        await pageSize(page, first, '10');
        await first.getByRole('button', { name: 'Next page' }).click();
        await expect(pageNav(first)).toContainText('11-12');
        await sortBy(page, first, 'Z-A');
        await expect(pageNav(first)).toContainText('1-10');
        await first.locator('[id$="-bulkEditButton"]').click();
        await row(first, avatars[11]).locator('input[type=checkbox]').check();
        await expect(first.locator('[id$="-bulkSelectedCount"]')).toContainText('1');
        await expect.poll(() => page.evaluate(async () => {
            const { characterLists } = await import('/scripts/character-list.js');
            const { resolveSettings } = await import('/scripts/settings-state.js');
            const { VIEW_SETTINGS } = await import('/scripts/setting-schemas.js');
            const session = characterLists().find(list => list.view.session !== undefined)?.view.session;
            return (await resolveSettings({ set: VIEW_SETTINGS, session }))['character_list/selection']?.value?.selecting;
        })).toBe(true);

        await openAnother(page);
        await expect(rightTabs(page)).toHaveCount(2);
        const second = shown(page);
        await expect(searchBar(second)).toHaveValue('Copied');
        await expect(second.locator('[id$="-character_sort_order"]')).toContainText('Z-A');
        await expect(second.locator('[id$="-character-page-size"]')).toContainText('10');
        await expect(rows(second).first().locator('.ch_name')).toHaveText('Copied 12');
        await expect(second.locator('[id$="-bulkEditButton"]')).toHaveAttribute('aria-pressed', 'false');
        await expect(row(second, avatars[11]).locator('input[type=checkbox]')).toHaveCount(0);

        await rightTabs(page).first().click();
        await expect(shown(page).locator('[id$="-bulkEditButton"]')).toHaveAttribute('aria-pressed', 'true');
        await expect(shown(page).locator('[id$="-bulkSelectedCount"]')).toContainText('1');
    });

    test('two tabs keep their own search, sort and page', async ({ page }) => {
        await createCharacters(page, [...numbered('Apple', 12), ...numbered('Berry', 3)]);
        await openFromRail(page);
        await search(shown(page), 'Apple');
        await pageSize(page, shown(page), '10');
        await shown(page).getByRole('button', { name: 'Next page' }).click();
        await expect(pageNav(shown(page))).toContainText('11-12');

        await openAnother(page);
        await expect(rightTabs(page)).toHaveCount(2);
        await expect(searchBar(shown(page))).toHaveValue('Apple');
        await search(shown(page), 'Berry');
        await sortBy(page, shown(page), 'Z-A');
        await expect(rows(shown(page))).toHaveCount(3);
        await expect(rows(shown(page)).first().locator('.ch_name')).toHaveText('Berry 03');

        await rightTabs(page).first().click();
        const first = shown(page);
        await expect(searchBar(first)).toHaveValue('Apple');
        await expect(first.locator('[id$="-character_sort_order"]')).toContainText('Search');
        await expect(pageNav(first)).toContainText('11-12');
        await expect(rows(first).first().locator('.ch_name')).toHaveText('Apple 11');

        await rightTabs(page).last().click();
        await expect(searchBar(shown(page))).toHaveValue('Berry');
        await expect(rows(shown(page)).first().locator('.ch_name')).toHaveText('Berry 03');
    });

    test('keeps search and character_list/page over reload', async ({ page }) => {
        await createCharacters(page, numbered('Kept', 12));
        await openFromRail(page);
        await search(shown(page), 'Kept');
        await pageSize(page, shown(page), '10');
        await shown(page).getByRole('button', { name: 'Next page' }).click();
        await expect(pageNav(shown(page))).toContainText('11-12');
        await expect.poll(() => page.evaluate(async () => {
            const { characterLists } = await import('/scripts/character-list.js');
            const { resolveSettings } = await import('/scripts/settings-state.js');
            const { VIEW_SETTINGS } = await import('/scripts/setting-schemas.js');
            const session = characterLists().find(list => list.view.session !== undefined)?.view.session;
            const resolved = await resolveSettings({ set: VIEW_SETTINGS, session });
            return [resolved['character_list/page']?.value, resolved['character_list/place']?.value?.position];
        })).toEqual([2, 10]);

        await page.reload();
        await loadApp(page);
        await expect(shown(page)).toBeVisible();
        await expect(searchBar(shown(page))).toHaveValue('Kept');
        await expect(pageNav(shown(page))).toContainText('11-12');
        await expect(rows(shown(page)).first().locator('.ch_name')).toHaveText('Kept 11');
    });

    test('bulk Favorite sets fav on selected characters', async ({ page }) => {
        const avatars = await createCharacters(page, ['Bulky One', 'Bulky Two']);
        await openFromRail(page);
        const tab = shown(page);
        await search(tab, 'Bulky');
        await expect(rows(tab)).toHaveCount(2);
        await tab.locator('[id$="-bulkEditButton"]').click();
        await expect(tab.locator('[id$="-bulkEditButton"]')).toHaveAttribute('aria-pressed', 'true');
        for (const avatar of avatars) await row(tab, avatar).locator('input[type=checkbox]').check();
        await expect(tab.locator('[id$="-bulkSelectedCount"]')).toContainText('2');
        await tab.getByRole('button', { name: 'Actions for selected characters', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Favorite', exact: true }).click();
        for (const avatar of avatars) {
            await expect.poll(() => page.evaluate(async (avatar) => {
                const headers = window['stTest'].context().getRequestHeaders();
                const response = await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) });
                const fav = (await response.json()).fav;
                return fav === true || fav === 'true';
            }, avatar)).toBe(true);
            await expect(row(tab, avatar)).toHaveClass(/is_fav/);
        }
        await expect(tab.locator('[id$="-bulkEditButton"]')).toHaveAttribute('aria-pressed', 'false');
    });

    test('.characters-page-favs follows search', async ({ page }) => {
        const [alpha, beta] = await createCharacters(page, ['Starred Alpha', 'Starred Beta']);
        for (const avatar of [alpha, beta]) await api(page, '/api/characters/fav', { avatar, fav: true });
        await openFromRail(page);
        const favs = shown(page).locator('.characters-page-favs');
        await expect(favs.locator(`[data-avatar="${alpha}"]`)).toBeVisible();
        await expect(favs.locator(`[data-avatar="${beta}"]`)).toBeVisible();
        await search(shown(page), 'Starred Beta');
        await expect(favs.locator(`[data-avatar="${alpha}"]`)).toHaveCount(0);
        await expect(favs.locator(`[data-avatar="${beta}"]`)).toBeVisible();
        await search(shown(page), 'Nothing Matches This');
        await expect(favs.locator('.avatar')).toHaveCount(0);
        await expect(favs).toContainText('Favorite characters to add them to HotSwaps');
    });

    test('opens a folder entry and goes back via the location bar', async ({ page }) => {
        const folder = 'page-folder';
        const mark = 'page-folder-mark';
        const tag = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ folderType) => api(page, '/api/tags/create', {
            tag: { id, name, folder_type: folderType, sort_order: -Date.now(), is_hidden_on_character_card: false, color: '', color2: '', create_date: Date.now() },
        });
        await tag(folder, 'Shelved Box', 'CLOSED');
        await tag(mark, mark, 'NONE');
        const [inside, outside] = await createCharacters(page, ['Shelved Inside', 'Shelved Outside']);
        await api(page, '/api/tags/assign', { id: inside, tagId: folder });
        for (const id of [inside, outside]) await api(page, '/api/tags/assign', { id, tagId: mark });
        await openFromRail(page);
        const tab = shown(page);
        // A tag filter, not a search: a search lists no folders.
        const prefix = String(await tab.locator('[id$="-character-page-size"]').getAttribute('id')).replace(/-character-page-size$/, '');
        await page.evaluate(async ({ prefix, mark }) => {
            const { characterLists } = await import('/scripts/character-list.js');
            characterLists().find(each => each.idPrefix === prefix)?.setView({ tags: { include: [mark], exclude: [], mode: 'and' } });
        }, { prefix, mark });
        const entry = tab.locator(`.characters-page-rows .bogus_folder_select[data-folder-case="${folder}"]`);
        const bar = tab.locator('nav[aria-label="Breadcrumbs"]');
        await expect(row(tab, outside)).toBeVisible();
        await expect(row(tab, inside)).toHaveCount(0);
        await expect(bar).toHaveText('All characters');
        await entry.click();
        await expect(row(tab, inside)).toBeVisible();
        await expect(row(tab, outside)).toHaveCount(0);
        await expect(bar).toHaveText('All characters›Shelved Box');
        await bar.getByRole('button', { name: 'All characters' }).click();
        await expect(row(tab, outside)).toBeVisible();
        await expect(entry).toBeVisible();
        await expect(bar).toHaveText('All characters');
    });

    test('character_view_picker saves and applies a view', async ({ page }) => {
        await createCharacters(page, ['Viewed Kept', 'Viewed Other']);
        await openFromRail(page);
        const tab = shown(page);
        await search(tab, 'Viewed Kept');
        await expect(rows(tab)).toHaveCount(1);
        const picker = tab.locator('[id$="-character_view_picker"]');
        await picker.click();
        await page.locator('.view_picker_save input').fill('Only kept');
        await page.locator('.view_picker_save .menu_button').click();
        await expect(picker.locator('.view_picker_name')).toHaveText('Only kept');

        await picker.click();
        await page.locator('.view_picker_row[data-view-id=""] .view_picker_row_name').click();
        await expect(picker.locator('.view_picker_name')).toHaveText('All characters');
        await expect(searchBar(tab)).toHaveValue('');

        await picker.click();
        await page.locator('.view_picker_row_name', { hasText: 'Only kept' }).click();
        await expect(searchBar(tab)).toHaveValue('Viewed Kept');
        await expect(rows(tab)).toHaveCount(1);
    });

    test('import from header turns to the imported card page and flashes it', async ({ page }) => {
        await createCharacters(page, numbered('Shown', 12));
        await openFromRail(page);
        const tab = shown(page);
        await search(tab, 'Shown');
        await pageSize(page, tab, '10');
        await expect(pageNav(tab)).toContainText('1-10');

        const chooser = page.waitForEvent('filechooser');
        await tab.locator('[data-action="import"]').click();
        const card = { name: 'Shown 99', description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '' };
        await (await chooser).setFiles({ name: 'shown-99.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(card)) });

        const imported = tab.locator('.characters-page-rows .character_select', { hasText: 'Shown 99' });
        await expect(imported).toBeVisible();
        await expect(imported).toHaveClass(/flash/);
        await expect(pageNav(tab)).toContainText('11-13');
    });
});
