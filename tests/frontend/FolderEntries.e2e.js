import { test, expect } from './fixtures.js';
import { act, createTag, openCharactersPage, setList, storedListSetting, testSetup } from './frontent-test-utils.js';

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
 * Narrows the list to the characters with a new plain tag, by a tag filter: a search would list no folders.
 * @param {import('@playwright/test').Page} page
 * @param {string} name the tag's
 * @param {string[]} characters
 */
async function narrowTo(page, name, characters) {
    const id = await createTag(page, name, { on: characters });
    await setList(page, { search: '', tags: { include: [id] } });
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
const folderCase = async page => await storedListSetting(page, 'folder_case') ?? 'none';

test.describe('folders', () => {
    test.setTimeout(120000);
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await openCharactersPage(page);
    });

    test('opens a folder, says where the list is, and keeps it after reload', async ({ page }) => {
        const inside = await createCharacter(page, 'Crate Inside');
        const outside = await createCharacter(page, 'Crate Outside');
        const folderId = await createTag(page, 'Crate', { folder: 'CLOSED', on: [inside] });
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
        const inside = await createCharacter(page, 'Pending Inside');
        const outside = await createCharacter(page, 'Pending Outside');
        const folderId = await createTag(page, 'Pending', { folder: 'CLOSED', on: [inside] });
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
        const inside = await createCharacter(page, 'Locker Inside');
        const folderId = await createTag(page, 'Locker', { folder: 'CLOSED', on: [inside] });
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
        const inside = await createCharacter(page, 'Hush Inside');
        const folderId = await createTag(page, 'Hush Crate', { folder: 'CLOSED', on: [inside] });
        await setSearchTerm(page, 'Hush');
        await expect(row(page, inside)).toBeVisible();
        await expect(page.locator('.characters-page-rows .bogus_folder_select')).toHaveCount(0);
        await setSearchTerm(page, '');
        await expect(folderEntry(page, folderId)).toBeVisible();
    });

    test('updates folder entries when a tag\'s folder type changes', async ({ page }) => {
        const inside = await createCharacter(page, 'Later');
        const tagId = await createTag(page, 'Later', { folder: 'OPEN', on: [inside] });
        await narrowTo(page, 'later-mark', [inside]);
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, tagId)).toBeVisible();

        await act(page, 'tags.edit', { id: tagId, folder: 'CLOSED' });
        await expect(folderEntry(page, tagId)).toBeVisible();
        await expect(row(page, inside)).toHaveCount(0);

        await folderEntry(page, tagId).click();
        await expect(row(page, inside)).toBeVisible();
        await expect(location(page)).toHaveText('All characters›Later');
        await act(page, 'tags.edit', { id: tagId, folder: 'NONE' });
        await expect(location(page)).toHaveText('All characters');
        await expect(row(page, inside)).toBeVisible();
        await expect(folderEntry(page, tagId)).toHaveCount(0);
    });

    test('enters an open folder, whose characters stay listed outside it too', async ({ page }) => {
        const inside = await createCharacter(page, 'Ledge Inside');
        const outside = await createCharacter(page, 'Ledge Outside');
        const folderId = await createTag(page, 'Ledge', { folder: 'OPEN', on: [inside] });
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
        const name = `Long ${'shelf '.repeat(30).trim()}`;
        const inside = await createCharacter(page, 'Long Inside');
        const outside = await createCharacter(page, 'Long Outside');
        const folderId = await createTag(page, name, { folder: 'CLOSED', on: [inside] });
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
        const inside = await createCharacter(page, 'Filter Inside');
        const first = await createTag(page, 'Attic', { folder: 'OPEN', on: [inside] });
        const second = await createTag(page, 'Cellar', { folder: 'OPEN', on: [inside] });
        const list = page.locator('.characters-page-rows');
        const top = async () => (await list.boundingBox())?.y;
        const filters = page.locator('.characters-page [role="group"][aria-label="Folder filters"]');
        const include = (/** @type {string[]} */ ids) => setList(page, { search: '', tags: { include: ids } });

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
        const inside = await createCharacter(page, 'Tile Inside');
        const outside = await createCharacter(page, 'Tile Outside');
        const folderId = await createTag(page, 'Tile', { folder: 'CLOSED', on: [inside] });
        await setList(page, { grid: true });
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
        const inside = await createCharacter(page, 'OpenView In');
        const outside = await createCharacter(page, 'OpenView Out');
        const folderId = await createTag(page, 'Shelf', { folder: 'OPEN', on: [inside] });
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
