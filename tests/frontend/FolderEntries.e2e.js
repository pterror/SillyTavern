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
 * @param {string} id
 * @param {string} name
 * @param {'OPEN'|'CLOSED'} folderType
 * @param {number} [order]
 */
async function createFolder(page, id, name, folderType, order = -Date.now()) {
    await api(page, '/api/tags/create', {
        tag: { id, name, folder_type: folderType, sort_order: order, is_hidden_on_character_card: false, color: '', color2: '', create_date: Date.now() },
    });
}

/**
 * Narrows the list to the characters carrying a new plain tag, by a tag filter: a search would list no folders.
 * @param {import('@playwright/test').Page} page
 * @param {string} id the tag's id
 * @param {string[]} avatars
 */
async function narrowTo(page, id, avatars) {
    await api(page, '/api/tags/create', {
        tag: { id, name: id, folder_type: 'NONE', sort_order: -Date.now(), is_hidden_on_character_card: false, color: '', color2: '', create_date: Date.now() },
    });
    for (const avatar of avatars) await api(page, '/api/tags/assign', { id: avatar, tagId: id });
    await page.evaluate(async id => {
        const list = (await import('/scripts/characters-page.js')).charactersPageList();
        list.setView({ text: '', conditions: [], tags: { include: [id], exclude: [], mode: 'and' } });
    }, id);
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

/** @param {import('@playwright/test').Page} page */
const entries = page => page.locator('.characters-page-rows > *');
/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
const row = (page, avatar) => page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);
/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id a folder's tag id
 */
const folderEntry = (page, id) => page.locator(`.characters-page-rows .bogus_folder_select[data-folder-case="${id}"]`);
/** @param {import('@playwright/test').Page} page the bar saying which folder the list shows */
const location = page => page.locator('.characters-page nav[aria-label="Breadcrumbs"]');
/** @param {import('@playwright/test').Page} page */
const allCharacters = page => location(page).getByRole('button', { name: 'All characters' });
/** @param {import('@playwright/test').Page} page */
const folderCase = page => page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().getView().folderCase);

test.describe('folders', () => {
    test.setTimeout(120000);
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await openCharactersPage(page);
    });

    test('opens a folder, says where the list is, and keeps it after reload', async ({ page }) => {
        const folderId = 'closed-open';
        await createFolder(page, folderId, 'Crate', 'CLOSED');
        const inside = await createCharacter(page, 'Crate Inside');
        const outside = await createCharacter(page, 'Crate Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await narrowTo(page, 'crate-mark', [inside, outside]);
        await expect(location(page)).toHaveText('All characters');

        await folderEntry(page, folderId).click();
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toHaveCount(0);
        await expect(entries(page).first()).toHaveAttribute('data-avatar', inside);
        await expect(page.locator('.characters-page-rows .bogus_folder_select')).toHaveCount(0);
        await expect(location(page)).toHaveText('All characters›Crate');

        await page.reload();
        await loadApp(page);
        await openCharactersPage(page);
        await expect(row(page, inside)).toBeVisible();
        await expect(location(page)).toHaveText('All characters›Crate');

        await allCharacters(page).click();
        await expect(location(page)).toHaveText('All characters');
        await expect(row(page, outside)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);
        await expect(folderEntry(page, folderId)).toBeVisible();
    });

    test('keeps typed search text on Back despite a queued search edit', async ({ page }) => {
        const folderId = 'closed-pending';
        await createFolder(page, folderId, 'Pending', 'CLOSED');
        const inside = await createCharacter(page, 'Pending Inside');
        const outside = await createCharacter(page, 'Pending Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await narrowTo(page, 'pending-mark', [inside, outside]);
        await folderEntry(page, folderId).click();
        await expect(row(page, inside)).toBeVisible();
        await page.clock.install();
        await page.evaluate(term => {
            const field = document.querySelector('.characters-page [id$="-character_search_bar"]');
            field.value = term;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('.characters-page nav[aria-label="Breadcrumbs"] button').click();
        }, 'Pending Outside');
        await page.clock.runFor(1000);
        await expect(row(page, outside)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);
        await expect(page.locator('.characters-page [id$="-character_search_bar"]')).toHaveValue('Pending Outside');
        expect(await folderCase(page)).toBe('none');
    });

    test('opens a folder by keyboard and leaves it by Backspace or Escape in the list', async ({ page }) => {
        const folderId = 'closed-keys';
        await createFolder(page, folderId, 'Locker', 'CLOSED');
        const inside = await createCharacter(page, 'Locker Inside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await narrowTo(page, 'locker-mark', [inside]);

        const entry = folderEntry(page, folderId);
        for (const key of ['Backspace', 'Escape']) {
            await expect(entry).toHaveAttribute('tabindex', '0');
            await entry.focus();
            await page.keyboard.press('Enter');
            await expect(row(page, inside)).toBeVisible();
            await row(page, inside).focus();
            await page.keyboard.press(key);
            await expect(row(page, inside)).toHaveCount(0);
            await expect(location(page)).toHaveText('All characters');
        }
    });

    test('a search lists no folders, and finds what closed folders hold', async ({ page }) => {
        const folderId = 'closed-hush';
        await createFolder(page, folderId, 'Hush Crate', 'CLOSED');
        const inside = await createCharacter(page, 'Hush Inside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await setSearchTerm(page, 'Hush');
        await expect(row(page, inside)).toBeVisible();
        await expect(page.locator('.characters-page-rows .bogus_folder_select')).toHaveCount(0);
        await setSearchTerm(page, '');
        await expect(folderEntry(page, folderId)).toBeVisible();
    });

    test('updates folder entries when a tag\'s folder type changes', async ({ page }) => {
        const tagId = 'made-closed';
        await createFolder(page, tagId, 'Later', 'OPEN');
        const inside = await createCharacter(page, 'Later');
        await api(page, '/api/tags/assign', { id: inside, tagId });
        await narrowTo(page, 'later-mark', [inside]);
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, tagId)).toBeVisible();

        await api(page, '/api/tags/edit', { id: tagId, patch: { folder_type: 'CLOSED' } });
        await expect(folderEntry(page, tagId)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);

        await folderEntry(page, tagId).click();
        await expect(row(page, inside)).toBeVisible();
        await expect(location(page)).toHaveText('All characters›Later');
        await api(page, '/api/tags/edit', { id: tagId, patch: { folder_type: 'NONE' } });
        await expect(location(page)).toHaveText('All characters');
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, tagId)).toHaveCount(0);
        expect(await folderCase(page)).toBe('none');
    });

    test('enters an open folder, whose characters stay listed outside it too', async ({ page }) => {
        const folderId = 'open-ledge';
        await createFolder(page, folderId, 'Ledge', 'OPEN');
        const inside = await createCharacter(page, 'Ledge Inside');
        const outside = await createCharacter(page, 'Ledge Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await narrowTo(page, 'ledge-mark', [inside, outside]);

        await expect(folderEntry(page, folderId)).toBeVisible();
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toBeVisible();

        await folderEntry(page, folderId).click();
        await expect(location(page)).toHaveText('All characters›Ledge');
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toHaveCount(0);

        await allCharacters(page).click();
        await expect(row(page, outside)).toBeVisible();
        await expect(row(page, inside)).toBeVisible();
    });

    test('entering and leaving a folder never moves the list, however long its name', async ({ page }) => {
        const folderId = 'closed-long';
        const name = `Long ${'shelf '.repeat(60).trim()}`;
        await createFolder(page, folderId, name, 'CLOSED');
        const inside = await createCharacter(page, 'Long Inside');
        const outside = await createCharacter(page, 'Long Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await narrowTo(page, 'long-mark', [inside, outside]);
        const list = page.locator('.characters-page-rows');
        const top = async () => (await list.boundingBox())?.y;

        await expect(row(page, outside)).toBeVisible();
        const before = await top();
        expect(before).toBeDefined();
        await folderEntry(page, folderId).click();
        await expect(row(page, inside)).toBeVisible();
        await expect(location(page)).toHaveText(`All characters›${name}`);
        // Cut short on screen, whole to assistive tech.
        await expect(location(page)).toMatchAriaSnapshot(`
            - navigation "Breadcrumbs":
              - list:
                - listitem:
                  - button "All characters"
                - listitem: ${name}
        `);
        expect(await location(page).locator('[aria-current="location"]').evaluate(item => item.scrollWidth > item.clientWidth)).toBe(true);
        expect(await top()).toBe(before);

        await allCharacters(page).click();
        await expect(row(page, outside)).toBeVisible();
        await expect(location(page)).toHaveText('All characters');
        expect(await top()).toBe(before);
    });

    test('adding, removing and clearing folder filters never moves the list', async ({ page }) => {
        const first = 'filter-first';
        const second = 'filter-second';
        await createFolder(page, first, 'Attic', 'OPEN');
        await createFolder(page, second, 'Cellar', 'OPEN');
        const inside = await createCharacter(page, 'Filter Inside');
        await api(page, '/api/tags/assign', { id: inside, tagId: first });
        await api(page, '/api/tags/assign', { id: inside, tagId: second });
        const list = page.locator('.characters-page-rows');
        const top = async () => (await list.boundingBox())?.y;
        const filters = page.locator('.characters-page [role="group"][aria-label="Folder filters"]');
        const include = (/** @type {string[]} */ ids) => page.evaluate(async ids => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            list.setView({ text: '', conditions: [], tags: { include: ids, exclude: [], mode: 'and' } });
        }, ids);

        await expect(row(page, inside)).toBeVisible();
        const before = await top();
        expect(before).toBeDefined();
        await include([first, second]);
        await expect(filters.locator('.tag')).toHaveCount(2);
        // Beside the breadcrumbs, as the one landmark on their line.
        await expect(location(page)).toHaveText('All characters');
        await expect(page.locator('.characters-page nav[aria-label="Folder filters"]')).toHaveCount(0);
        expect(await top()).toBe(before);

        const removeFirst = filters.getByRole('button', { name: 'Remove Attic' });
        await removeFirst.focus();
        await page.keyboard.press('Enter');
        await expect(filters.locator('.tag')).toHaveCount(1);
        expect(await top()).toBe(before);

        await filters.getByRole('button', { name: 'Clear' }).click();
        await expect(filters).toHaveCount(0);
        await expect(row(page, inside)).toBeVisible();
        expect(await top()).toBe(before);
    });

    test('renders folders as tiles', async ({ page }) => {
        const folderId = 'closed-tile';
        await createFolder(page, folderId, 'Tile', 'CLOSED');
        const inside = await createCharacter(page, 'Tile Inside');
        const outside = await createCharacter(page, 'Tile Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        const setTiles = (/** @type {boolean} */ on) => page.evaluate(async (on) => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            if (list.grid() !== on) list.toggleGrid();
        }, on);
        await setTiles(true);
        await narrowTo(page, 'tile-mark', [inside, outside]);
        const entry = folderEntry(page, folderId);
        await expect(entry).toBeVisible();
        const tile = await entry.boundingBox();
        const character = await page.locator('.characters-page-rows .character_select').first().boundingBox();
        expect(tile && character && Math.abs(tile.width - character.width) <= 2).toBe(true);
        await entry.click();
        await expect(location(page)).toBeVisible();
        await expect(row(page, inside)).toBeVisible();
    });

    test('lists an open folder as a view in the picker Folders section', async ({ page }) => {
        const folderId = 'open';
        await createFolder(page, folderId, 'Shelf', 'OPEN');
        const inside = await createCharacter(page, 'OpenView In');
        const outside = await createCharacter(page, 'OpenView Out');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await setSearchTerm(page, '');

        await page.locator('.characters-page [id$=-character_view_picker]').click();
        const folderRow = page.locator(`.view_picker_popover .view_picker_folder[data-view-id="folder:${folderId}"]`);
        await expect(folderRow).toBeVisible();
        await folderRow.locator('.view_picker_row_name').click();
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Shelf');
        await setSearchTerm(page, 'OpenView');
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toHaveCount(0);

        await page.locator('.characters-page [id$=-character_view_picker]').click();
        await expect(page.locator('.view_picker_unsaved [data-action="save"]')).toHaveCount(0);
        await expect(page.locator('.view_picker_unsaved [data-action="save-as"]')).toBeVisible();
        await page.keyboard.press('Escape');
    });
});
