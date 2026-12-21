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
        return response.text();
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
 * @param {string} id a folder's tag id, or "none" for the Back entry
 */
const folderEntry = (page, id) => page.locator(`.characters-page-rows .bogus_folder_select[data-folder-case="${id}"]`);

test.describe('folders', () => {
    test.setTimeout(120000);
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await openCharactersPage(page);
    });

    test('opens a folder behind a back entry and keeps it after reload', async ({ page }) => {
        const folderId = 'closed-open';
        await createFolder(page, folderId, 'Crate', 'CLOSED');
        const inside = await createCharacter(page, 'Crate Inside');
        const outside = await createCharacter(page, 'Crate Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await setSearchTerm(page, 'Crate');

        await folderEntry(page, folderId).click();
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toHaveCount(0);
        await expect(entries(page).first()).toHaveAttribute('data-folder-case', 'none');
        await expect(folderEntry(page, 'none')).toHaveAttribute('aria-label', 'Go back');
        await expect(folderEntry(page, folderId)).toHaveCount(0);

        await page.reload();
        await loadApp(page);
        await openCharactersPage(page);
        await setSearchTerm(page, 'Crate');
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, 'none')).toBeVisible();

        await folderEntry(page, 'none').click();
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
        await setSearchTerm(page, 'Pending');
        await folderEntry(page, folderId).click();
        await expect(row(page, inside)).toBeVisible();
        await page.clock.install();
        await page.evaluate(term => {
            const field = document.querySelector('.characters-page [id$="-character_search_bar"]');
            field.value = term;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('.characters-page-rows [data-folder-case="none"]').click();
        }, 'Pending Outside');
        await page.clock.runFor(1000);
        await expect(row(page, outside)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);
        await expect(page.locator('.characters-page [id$="-character_search_bar"]')).toHaveValue('Pending Outside');
        expect(await page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().getView().folderCase)).toBe('none');
    });

    test('opens and leaves a folder by keyboard', async ({ page }) => {
        const folderId = 'closed-keys';
        await createFolder(page, folderId, 'Locker', 'CLOSED');
        const inside = await createCharacter(page, 'Locker Inside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await setSearchTerm(page, 'Locker');

        const entry = folderEntry(page, folderId);
        await expect(entry).toHaveAttribute('tabindex', '0');
        await entry.focus();
        await page.keyboard.press('Enter');
        await expect(row(page, inside)).toBeVisible();

        const back = folderEntry(page, 'none');
        await expect(back).toHaveAttribute('tabindex', '0');
        await back.focus();
        await page.keyboard.press('Enter');
        await expect(row(page, inside)).toHaveCount(0);
        await expect(folderEntry(page, folderId)).toBeVisible();
    });

    test('updates folder entries when a tag\'s folder type changes', async ({ page }) => {
        const tagId = 'made-closed';
        await createFolder(page, tagId, 'Later', 'OPEN');
        const inside = await createCharacter(page, 'Later');
        await api(page, '/api/tags/assign', { id: inside, tagId });
        await setSearchTerm(page, 'Later');
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, tagId).locator('.fa-folder-open')).toBeVisible();

        await api(page, '/api/tags/edit', { id: tagId, patch: { folder_type: 'CLOSED' } });
        await expect(folderEntry(page, tagId).locator('.fa-folder-closed')).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);

        await folderEntry(page, tagId).click();
        await expect(row(page, inside)).toBeVisible();
        await api(page, '/api/tags/edit', { id: tagId, patch: { folder_type: 'NONE' } });
        await expect(folderEntry(page, 'none')).toHaveCount(0);
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, tagId)).toHaveCount(0);
        expect(await page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().getView().folderCase)).toBe('none');
    });

    test('enters an open folder, whose characters stay listed outside it too', async ({ page }) => {
        const folderId = 'open-ledge';
        await createFolder(page, folderId, 'Ledge', 'OPEN');
        const inside = await createCharacter(page, 'Ledge Inside');
        const outside = await createCharacter(page, 'Ledge Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await setSearchTerm(page, 'Ledge');

        await expect(folderEntry(page, folderId).locator('.fa-folder-open')).toBeVisible();
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toBeVisible();

        await folderEntry(page, folderId).click();
        await expect(folderEntry(page, 'none')).toBeVisible();
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toHaveCount(0);

        await folderEntry(page, 'none').click();
        await expect(row(page, outside)).toBeVisible();
        await expect(row(page, inside)).toBeVisible();
    });

    test('renders folders and the back entry as tiles', async ({ page }) => {
        const folderId = 'closed-tile';
        await createFolder(page, folderId, 'Tile', 'CLOSED');
        const inside = await createCharacter(page, 'Tile Inside');
        await createCharacter(page, 'Tile Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        const setTiles = (/** @type {boolean} */ on) => page.evaluate(async (on) => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            if (list.grid() !== on) list.toggleGrid();
        }, on);
        await setTiles(true);
        await setSearchTerm(page, 'Tile');
        const entry = folderEntry(page, folderId);
        await expect(entry).toBeVisible();
        const tile = await entry.boundingBox();
        const character = await page.locator('.characters-page-rows .character_select').first().boundingBox();
        expect(tile && character && Math.abs(tile.width - character.width) <= 2).toBe(true);
        await entry.click();
        await expect(folderEntry(page, 'none')).toBeVisible();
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
