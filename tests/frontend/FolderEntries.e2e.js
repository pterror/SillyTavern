import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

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
    if (!(await page.locator('#character_search_bar').isVisible())) {
        await page.locator('#rm_button_search').click();
    }
    await page.locator('#character_search_bar').fill(term);
}

/** @param {import('@playwright/test').Page} page */
const entries = page => page.locator('#rm_print_characters_block > *');
/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
const row = (page, avatar) => page.locator(`#rm_print_characters_block .character_select[data-avatar="${avatar}"]`);
/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id a closed folder's tag id, or "none" for the way back
 */
const folderEntry = (page, id) => page.locator(`#rm_print_characters_block .bogus_folder_select[data-folder-case="${id}"]`);

test.describe('folders', () => {
    test.setTimeout(120000);
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await openCharacterManagementDrawer(page);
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
        await openCharacterManagementDrawer(page);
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
            const field = document.querySelector('#character_search_bar');
            field.value = term;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('#rm_print_characters_block [data-folder-case="none"]').click();
        }, 'Pending Outside');
        await page.clock.runFor(1000);
        await expect(row(page, outside)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);
        await expect(page.locator('#character_search_bar')).toHaveValue('Pending Outside');
        expect(await page.evaluate(async () => (await import('/scripts/character-list.js')).getCharacterView().folderCase)).toBe('none');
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
        await expect(folderEntry(page, tagId)).toHaveCount(0);

        await api(page, '/api/tags/edit', { id: tagId, patch: { folder_type: 'CLOSED' } });
        await expect(folderEntry(page, tagId)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);

        await folderEntry(page, tagId).click();
        await expect(row(page, inside)).toBeVisible();
        await api(page, '/api/tags/edit', { id: tagId, patch: { folder_type: 'OPEN' } });
        await expect(folderEntry(page, 'none')).toHaveCount(0);
        await expect(row(page, inside)).toBeVisible();
        expect(await page.evaluate(async () => (await import('/scripts/character-list.js')).getCharacterView().folderCase)).toBe('none');
    });

    test('picks a closed folder\'s case with upstream\'s chooseBogusFolder()', async ({ page }) => {
        const folderId = 'closed-up';
        await createFolder(page, folderId, 'Crypt', 'CLOSED');
        const inside = await createCharacter(page, 'Crypt');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        await setSearchTerm(page, 'Crypt');
        await expect(folderEntry(page, folderId)).toBeVisible();

        await page.evaluate(async id => (await import('/scripts/tags.js')).chooseBogusFolder(null, id), folderId);
        await expect(row(page, inside)).toBeVisible();
        expect(await page.evaluate(async () => (await import('/scripts/tags.js')).isBogusFolderOpen())).toBe(true);

        await page.evaluate(async id => (await import('/scripts/tags.js')).chooseBogusFolder(null, id, true), folderId);
        await expect(folderEntry(page, folderId)).toBeVisible();
    });

    test('renders folders and the back entry as tiles', async ({ page }) => {
        const folderId = 'closed-tile';
        await createFolder(page, folderId, 'Tile', 'CLOSED');
        const inside = await createCharacter(page, 'Tile Inside');
        await createCharacter(page, 'Tile Outside');
        await api(page, '/api/tags/assign', { id: inside, tagId: folderId });
        const setTiles = (/** @type {boolean} */ on) => page.evaluate(async (on) => {
            const { power_user } = await import('/scripts/power-user.js');
            const { saveSettingsDebounced } = await import('/script.js');
            const { setViewState } = await import('/scripts/view-state.js');
            power_user.charListGrid = on;
            for (const layout of ['charListGrid', 'charGalleryGrid']) document.body.classList.toggle(layout, on);
            saveSettingsDebounced('power_user.charListGrid');
            setViewState('character_list/grid', on);
        }, on);
        await setTiles(true);
        await setSearchTerm(page, 'Tile');
        const entry = folderEntry(page, folderId);
        await expect(entry).toBeVisible();
        const tile = await entry.boundingBox();
        const character = await page.locator('#rm_print_characters_block .character_select').first().boundingBox();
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

        await page.locator('#character_view_picker').click();
        const folderRow = page.locator(`.view_picker_popover .view_picker_folder[data-view-id="folder:${folderId}"]`);
        await expect(folderRow).toBeVisible();
        await folderRow.locator('.view_picker_row_name').click();
        await expect(page.locator('#character_view_picker .view_picker_name')).toHaveText('Shelf');
        await setSearchTerm(page, 'OpenView');
        await expect(row(page, inside)).toBeVisible();
        await expect(row(page, outside)).toHaveCount(0);

        await page.locator('#character_view_picker').click();
        await expect(page.locator('.view_picker_unsaved [data-action="save"]')).toHaveCount(0);
        await expect(page.locator('.view_picker_unsaved [data-action="save-as"]')).toBeVisible();
        await page.keyboard.press('Escape');
    });
});
