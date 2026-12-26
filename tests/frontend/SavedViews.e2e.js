import { test, expect } from './fixtures.js';
import { act, listSession, openCharactersPage, setList, storedListSetting, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/** @param {import('@playwright/test').Page} page */
async function readView(page) {
    const { favorites } = await storedListSetting(page, 'tag_filters') ?? {};
    return { text: await storedListSetting(page, 'search') ?? '', fav: favorites === 'SELECTED' };
}

/** @param {import('@playwright/test').Page} page */
async function openPicker(page) {
    if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) await page.locator('.characters-page [data-action="search"]').click();
    await page.locator('.characters-page [id$=-character_view_picker]').click();
    await expect(page.locator('.view_picker_popover')).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function saveAs(page, name) {
    await openPicker(page);
    await page.locator('.view_picker_save input').fill(name);
    await page.locator('.view_picker_save .menu_button').click();
    await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText(name);
}

/** @param {import('@playwright/test').Page} page */
async function pickerNames(page) {
    return page.locator('.view_picker_popover .view_picker_row:not(.view_picker_folder) .view_picker_row_name').allTextContents();
}

test.describe('saved views', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharactersPage(page);
    });

    test('saves the list as a view and restores it', async ({ page }) => {
        await setList(page, { search: 'castle', fav: true });
        await saveAs(page, 'Castles');

        await openPicker(page);
        await page.locator('.view_picker_row[data-view-id=""] .view_picker_row_name').click();
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('All characters');
        expect(await readView(page)).toMatchObject({ text: '', fav: false });

        await openPicker(page);
        await page.locator('.view_picker_row_name', { hasText: 'Castles' }).click();
        expect(await readView(page)).toMatchObject({ text: 'castle', fav: true });

        await page.reload();
        await awaitAppReady(page);
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Castles', { useInnerText: false });
        await expect.poll(async () => (await readView(page)).text).toBe('castle');
    });

    test('keeps a pending rename or delete while the views change', async ({ page }) => {
        for (const name of ['One', 'Two', 'Three']) {
            await setList(page, { search: name.toLowerCase() });
            await saveAs(page, name);
        }
        await openPicker(page);
        const other = await page.locator('.view_picker_row', { hasText: 'Three' }).getAttribute('data-view-id');
        const redraw = (/** @type {string} */ name) => act(page, 'characterList.renameSaved', { view: other, name });

        await page.locator('.view_picker_row', { hasText: 'Two' }).locator('[data-action="rename"]').click();
        await page.locator('.view_picker_rename').fill('Half typ');
        await redraw('Four');
        await expect(page.locator('.view_picker_rename')).toHaveValue('Half typ');
        await expect(page.locator('.view_picker_rename')).toBeFocused();
        await page.locator('.view_picker_rename').press('Escape');

        await page.locator('.view_picker_row', { hasText: 'One' }).locator('[data-action="delete"]').click();
        await redraw('Five');
        await page.locator('.view_picker_confirm').click();
        await expect.poll(() => pickerNames(page)).toEqual(['All characters', 'Two', 'Five']);
    });

    test('closes the picker on Escape and leaves the list shown', async ({ page }) => {
        await openPicker(page);
        await page.locator('.view_picker_popover input[type="search"]').press('Escape');
        await expect(page.locator('.view_picker_popover')).toHaveCount(0);
        await expect(page.locator('.characters-page')).toBeVisible();
    });

    test('marks a changed view unsaved until saved or discarded', async ({ page }) => {
        await setList(page, { search: 'knight' });
        await saveAs(page, 'Knights');
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).not.toHaveClass(/unsaved/);

        await setList(page, { search: 'knight', fav: true });
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).toHaveClass(/unsaved/);
        await openPicker(page);
        await page.locator('.view_picker_unsaved [data-action="discard"]').click();
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).not.toHaveClass(/unsaved/);
        expect(await readView(page)).toMatchObject({ text: 'knight', fav: false });

        await setList(page, { search: 'paladin' });
        await page.locator('.view_picker_unsaved [data-action="save"]').click();
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).not.toHaveClass(/unsaved/);
        const id = await page.locator('.characters-page [id$=-character_view_picker]').getAttribute('data-view-id');
        expect(id).toMatch(/./);
        await setList(page, { search: 'other' });
        await openPicker(page);
        await page.locator('.view_picker_unsaved [data-action="discard"]').click();
        expect((await readView(page)).text).toBe('paladin');
    });

    test('asks before switching away from unsaved changes', async ({ page }) => {
        await setList(page, { search: 'orc' });
        await saveAs(page, 'Orcs');
        await setList(page, { search: 'goblin' });
        await saveAs(page, 'Goblins');
        await setList(page, { search: 'goblin king' });

        await openPicker(page);
        await page.locator('.view_picker_row_name', { hasText: 'Orcs' }).click();
        await expect(page.locator('.view_picker_unsaved')).toContainText('Unsaved changes to "Goblins"');
        await page.locator('.view_picker_unsaved [data-action="keep"]').click();
        await expect(page.locator('.view_picker_popover')).toHaveCount(0);
        expect((await readView(page)).text).toBe('goblin king');

        await openPicker(page);
        await page.locator('.view_picker_row_name', { hasText: 'Orcs' }).click();
        await page.locator('.view_picker_unsaved [data-action="discard"]').click();
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Orcs');
        expect((await readView(page)).text).toBe('orc');
    });

    test('keeps unsaved changes across a reload', async ({ page }) => {
        await setList(page, { search: 'mage' });
        await saveAs(page, 'Mages');
        await setList(page, { search: 'archmage' });
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).toHaveClass(/unsaved/);

        await page.reload();
        await awaitAppReady(page);
        await expect.poll(async () => (await readView(page)).text).toBe('archmage');
        await expect(page.locator('.characters-page [id$=-character_view_picker]')).toHaveClass(/unsaved/);
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Mages');

        await openCharactersPage(page);
        await openPicker(page);
        await page.locator('.view_picker_row[data-view-id=""] .view_picker_row_name').click();
        await page.locator('.view_picker_unsaved [data-action="discard"]').click();
        await setList(page, { search: 'witch' });
        await page.reload();
        await awaitAppReady(page);
        await expect.poll(async () => (await readView(page)).text).toBe('witch');
        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('All characters');
    });

    test('restores search text typed just before a reload as a draft', async ({ page }) => {
        await openPicker(page);
        await page.locator('.view_picker_popover input[type="search"]').press('Escape');
        await page.locator('.characters-page [id$="-character_search_bar"]').fill('');
        await page.locator('.characters-page [id$="-character_search_bar"]').pressSequentially('quick');
        await page.reload();
        await awaitAppReady(page);
        await expect.poll(async () => (await readView(page)).text).toBe('quick');
    });

    test('follows a view that another tab changes', async ({ page, context }) => {
        await setList(page, { search: 'dragon' });
        await saveAs(page, 'Dragons');
        const id = await page.locator('.characters-page [id$=-character_view_picker]').getAttribute('data-view-id');

        const other = await context.newPage();
        await other.goto(page.url());
        await testSetup.awaitST({ page: other });
        const session = await listSession(other);
        await act(other, 'characterList.choose', { view: id }, session);
        await setList(other, { search: 'wyrm' });
        await act(other, 'characterList.save', {}, session);
        await act(other, 'characterList.renameSaved', { view: id, name: 'Wyrms' });

        await expect(page.locator('.characters-page [id$=-character_view_picker] .view_picker_name')).toHaveText('Wyrms');
        await expect(page.locator('.characters-page [id$="-character_search_bar"]')).toHaveValue('wyrm');
        await other.close();
    });
});
