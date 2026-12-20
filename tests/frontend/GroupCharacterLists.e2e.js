import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const CANDIDATE_SEARCH = '[id="group-candidates-character_search_bar"]';
const MEMBER_SEARCH = '[id="group-members-character_search_bar"]';
const MEMBER_SORT = '[id="group-members-character_sort_order"]';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 * @param {object} body
 * @returns {Promise<any>} parsed JSON, or the raw text if it isn't JSON
 */
function post(page, path, body) {
    return page.evaluate(async ({ path, body }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`${path}: ${response.status}`);
        const text = await response.text();
        try {
            return JSON.parse(text);
        } catch {
            return text;
        }
    }, { path, body });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 * @returns {Promise<string[]>} avatars
 */
function createCharacters(page, names) {
    return page.evaluate(async (names) => {
        const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
        const avatars = [];
        for (const name of names) {
            const form = new FormData();
            form.set('ch_name', name);
            const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
            if (!response.ok) throw new Error(`create: ${response.status}`);
            avatars.push(await response.text());
        }
        return avatars;
    }, names);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} members
 * @returns {Promise<string>} group id
 */
async function openNewGroup(page, name, members) {
    const id = String((await post(page, '/api/groups/create', { name, members })).id);
    await page.evaluate(async id => (await import('/scripts/group-chats.js')).openGroupById(id), id);
    return id;
}

/**
 * Creates the characters, then creates and opens a group of `members(avatars)`.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 * @param {(avatars: string[]) => string[]} members member avatars, in group order
 * @returns {Promise<{ id: string, avatars: string[] }>}
 */
async function createGroup(page, names, members) {
    const avatars = await createCharacters(page, names);
    const id = await openNewGroup(page, names[0].split(' ')[0], members(avatars));
    return { id, avatars };
}

/** @param {import('@playwright/test').Page} page */
async function showLists(page) {
    await page.locator('#char-info-panel').evaluate(async element => {
        await window['$'](element).promise();
        const animations = element.getAnimations({ subtree: true });
        await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
    });
    const editor = page.locator('#groupCurrentMemberListToggle');
    if (!await editor.isVisible()) await page.locator('#charInfoDrawerIcon').click();
    if (!await page.locator(MEMBER_SEARCH).isVisible()) await editor.click();
    if (!await page.locator(CANDIDATE_SEARCH).isVisible()) await page.locator('#groupAddMemberListToggle').click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @returns {Promise<string[]>} members as returned by /api/groups/batch
 */
async function savedMembers(page, id) {
    return (await post(page, '/api/groups/batch', { ids: [id] }))[0].members;
}

/** @param {import('@playwright/test').Locator} tab a `.characters-page` */
async function showSearch(tab) {
    const search = tab.locator('[id$="-character_search_bar"]');
    if (!await search.isVisible()) await tab.locator('[data-action="search"]').click();
}

/** @param {import('@playwright/test').Page} page */
const candidates = page => page.locator('#rm_group_add_members .group_member');
/** @param {import('@playwright/test').Page} page */
const members = page => page.locator('#rm_group_members .group_member');
/** @param {import('@playwright/test').Locator} rows */
const avatarsOf = rows => rows.evaluateAll(rows => rows.map(row => row.getAttribute('data-avatar')));

test.describe('group editor #rm_group_members and #rm_group_add_members', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
    });

    test('group-candidates-bulk-add adds the bulk-selected candidates', async ({ page }) => {
        const names = ['Bulkadd one', 'Bulkadd two', 'Bulkadd three'];
        const { id, avatars } = await createGroup(page, names, avatars => [avatars[0]]);
        await showLists(page);
        await page.locator(CANDIDATE_SEARCH).fill('Bulkadd');
        await expect(candidates(page)).toHaveCount(2);
        await page.locator('[id="group-candidates-bulkEditButton"]').click();
        for (const avatar of avatars.slice(1)) {
            await page.locator(`#rm_group_add_members [data-avatar="${avatar}"] .bulk_select_checkbox`).check();
        }
        await expect(page.locator('[id="group-candidates-bulkSelectedCount"]')).toContainText('2');
        await page.locator('[id="group-candidates-bulk-add"]').click();
        await expect.poll(() => savedMembers(page, id)).toEqual(expect.arrayContaining(avatars));
        await expect(members(page)).toHaveCount(3);
        await expect(candidates(page)).toHaveCount(0);
    });

    test('lists members in Member order; up/down reorder and save', async ({ page }) => {
        const names = ['Ordered a', 'Ordered b', 'Ordered c'];
        const { id, avatars } = await createGroup(page, names, avatars => [avatars[2], avatars[0], avatars[1]]);
        await showLists(page);
        await expect(page.locator(MEMBER_SORT)).toContainText('Member order');
        await expect.poll(() => avatarsOf(members(page))).toEqual([avatars[2], avatars[0], avatars[1]]);
        await members(page).first().locator('[data-action="down"]').click();
        await expect.poll(() => avatarsOf(members(page))).toEqual([avatars[0], avatars[2], avatars[1]]);
        await members(page).last().locator('[data-action="up"]').click();
        await expect.poll(() => avatarsOf(members(page))).toEqual([avatars[0], avatars[1], avatars[2]]);
        expect(await savedMembers(page, id)).toEqual([avatars[0], avatars[1], avatars[2]]);
    });

    test('search and filterByFavorites apply to candidates, not members', async ({ page }) => {
        const names = ['Sifted kept', 'Sifted fav', 'Sifted other', 'Unsifted'];
        const { avatars } = await createGroup(page, names, avatars => [avatars[0]]);
        await post(page, '/api/characters/fav', { avatar: avatars[1], fav: true });
        await showLists(page);
        await page.locator(CANDIDATE_SEARCH).fill('Sifted');
        await expect.poll(async () => (await avatarsOf(candidates(page))).sort())
            .toEqual([avatars[1], avatars[2]].sort());
        await page.locator('#rm_group_add_members_header .filterByFavorites').click();
        await expect(candidates(page)).toHaveCount(1);
        await expect(candidates(page)).toHaveAttribute('data-avatar', avatars[1]);
        await expect(members(page)).toHaveCount(1);
    });

    test('resets search and sort on openGroupById, keeping charactersPageList view', async ({ page }) => {
        const names = ['Fresh a', 'Fresh b', 'Fresh c'];
        await openCharactersPage(page);
        const { avatars } = await createGroup(page, names, avatars => [avatars[0], avatars[1]]);
        await page.evaluate(async () => {
            const { charactersPageList } = await import('/scripts/characters-page.js');
            charactersPageList().setView({ text: 'Kept search' });
        });
        await showLists(page);
        await page.locator(CANDIDATE_SEARCH).fill('Fresh');
        await expect(candidates(page)).toHaveCount(1);
        await page.locator(MEMBER_SORT).click();
        await page.getByRole('option', { name: 'Z-A', exact: true }).click();
        await expect.poll(() => avatarsOf(members(page))).toEqual([avatars[1], avatars[0]]);

        await openNewGroup(page, 'Fresh other', [avatars[0], avatars[2]]);
        await showLists(page);
        await expect(page.locator(CANDIDATE_SEARCH)).toHaveValue('');
        await expect(page.locator(MEMBER_SORT)).toContainText('Member order');
        await expect.poll(() => avatarsOf(members(page))).toEqual([avatars[0], avatars[2]]);
        await expect(candidates(page).filter({ hasText: 'Fresh b' })).toHaveCount(1);
        expect(await page.evaluate(async () => {
            const { charactersPageList } = await import('/scripts/characters-page.js');
            return charactersPageList().getView().text;
        })).toBe('Kept search');
    });
});

test('commandPalette: Favorite acts on the visible tab\'s bulk selection only', async ({ page }) => {
    test.setTimeout(120000);
    await testSetup.awaitST({ page });
    const avatars = await createCharacters(page, ['Paletted tab', 'Paletted other']);
    const fav = async (/** @type {string} */ avatar) => [true, 'true'].includes(
        (await post(page, '/api/characters/get', { avatar_url: avatar })).fav);

    await openCharactersPage(page);
    await page.locator('.characters-page [id$=-bulkEditButton]').click();
    const otherRow = page.locator(`.characters-page-rows .character_select[data-avatar="${avatars[1]}"]`);
    await otherRow.locator('input[type=checkbox]').check();
    await expect(page.locator('.characters-page [id$=-bulkSelectedCount]')).toContainText('1');

    await page.locator('#tab_strip .layout-group > .tab-strip > [role=tab]', { hasText: 'Characters' }).last().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open another tab of this page' }).click();
    await expect(page.locator('#tab_strip .layout-group > .tab-strip > [role=tab]', { hasText: 'Characters' })).toHaveCount(2);
    const tab = page.locator('#tab_strip .page-tab[data-page="characters"]:not([hidden]) .characters-page');
    const tabRows = tab.locator('.characters-page-rows .character_select');
    await expect(tabRows.first()).toBeVisible();
    await showSearch(tab);
    await tab.locator('[id$="-character_search_bar"]').fill('Paletted tab');
    await expect(tabRows).toHaveCount(1);
    // A tab opened from another doesn't take its bulk selection (`selection` is `copied: false`).
    await expect(tab.locator('[id$="-bulkEditButton"]')).toHaveAttribute('aria-pressed', 'false');
    await tab.locator('[id$="-bulkEditButton"]').click();
    await expect(tab.locator('[id$="-bulkSelectedCount"]')).toContainText('0');
    await tabRows.and(tab.locator(`[data-avatar="${avatars[0]}"]`)).locator('input[type=checkbox]').check();
    await expect(tab.locator('[id$="-bulkSelectedCount"]')).toContainText('1');

    await page.keyboard.press(`${MOD}+k`);
    const palette = page.locator('.commandPalette');
    await expect(palette.locator('[role=combobox]')).toBeFocused();
    await page.keyboard.type('Favorite');
    await expect(palette.locator('[role=option]').first()).toContainText('Favorite');
    await page.keyboard.press('Enter');
    await expect.poll(() => fav(avatars[0])).toBe(true);
    expect(await fav(avatars[1])).toBe(false);
});
