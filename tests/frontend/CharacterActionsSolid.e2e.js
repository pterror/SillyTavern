import { test, expect } from './fixtures.js';
import { characterRows, charactersPage, chatBox, createCharacters, favorites, fromTabMenu, openCharactersPage, testSetup, windowTabs } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page @param {string} text */
async function search(page, text) {
    const field = charactersPage(page).locator('[id$="-character_search_bar"]');
    if (!await field.isVisible()) await charactersPage(page).locator('[data-action="search"]').click();
    await field.fill(text);
}

test('characters page: a right click selects nothing; Favorite, bulk Tag and Enter act on the row', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [character, other] = await createCharacters(page, ['Actions', 'Actions other']);
    await openCharactersPage(page);
    await search(page, 'Actions');
    const rowOf = (/** @type {string} */ id) => page.locator(`.characters-page-rows .character_select[data-avatar="${id}"]`);
    const row = rowOf(character);
    const editing = page.locator('.characters-page [id$=-bulkEditButton]');
    const item = (/** @type {string} */ name) => page.getByRole('menuitem', { name, exact: true });
    await row.click({ button: 'right' });
    await expect(item('Edit')).toBeVisible();
    await expect(editing).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.characters-page-rows .bulk_select_checkbox')).toHaveCount(0);
    await item('Favorite').click();
    await expect(row).toHaveClass(/is_fav/);
    await expect(editing).toHaveAttribute('aria-pressed', 'false');
    // While selecting: on a row that isn't selected the menu is that row's, and what is selected stays.
    await editing.click();
    await rowOf(other).locator('input[type=checkbox]').check();
    await row.click({ button: 'right' });
    await expect(item('Edit')).toBeVisible();
    await item('Favorite').click();
    await expect(row).not.toHaveClass(/is_fav/);
    await expect(rowOf(other)).not.toHaveClass(/is_fav/);
    await expect(rowOf(other).locator('.bulk_select_checkbox')).toBeChecked();
    await expect(row.locator('.bulk_select_checkbox')).not.toBeChecked();
    // On one of several selected rows it is about all of them.
    await row.locator('input[type=checkbox]').check();
    await row.click({ button: 'right' });
    await expect(item('Start with these characters')).toBeVisible();
    await expect(item('Edit')).toHaveCount(0);
    await item('Favorite').click();
    await expect(row).toHaveClass(/is_fav/);
    await expect(rowOf(other)).toHaveClass(/is_fav/);
    await expect(editing).toHaveAttribute('aria-pressed', 'false');
    await editing.click();
    await row.locator('input[type=checkbox]').check();
    await page.getByRole('button', { name: 'Actions for selected characters', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Duplicate', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Tag', exact: true }).click();
    await expect(page.locator('dialog[id$=-bulk_tag_shadow_popup]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[id$=-bulk_tag_shadow_popup]')).toHaveCount(0);
    await expect(editing).toHaveAttribute('aria-pressed', 'false');
    await expect(editing).toBeEnabled();
    await row.press('Enter');
    await expect(chatBox(page)).toBeVisible();
});

test('the palette\'s Favorite acts on the selection of the visible tab only', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [here, there] = await createCharacters(page, ['Paletted tab', 'Paletted other']);
    const selecting = () => charactersPage(page).locator('[id$=-bulkEditButton]');
    const row = (/** @type {string} */ character) => characterRows(page).locator(`.character_select[data-avatar="${character}"]`);
    await openCharactersPage(page);
    await search(page, 'Paletted');
    await selecting().click();
    await row(there).locator('input[type=checkbox]').check();

    await fromTabMenu(page, windowTabs(page).filter({ hasText: 'Characters' }).last(), 'Duplicate Tab');
    await expect(windowTabs(page).filter({ hasText: 'Characters' })).toHaveCount(2);
    await search(page, 'Paletted tab');
    await expect(row(there)).toHaveCount(0);
    await expect(selecting()).toHaveAttribute('aria-pressed', 'false');
    await selecting().click();
    await row(here).locator('input[type=checkbox]').check();

    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.locator('.commandPalette');
    await expect(page.locator('.commandPaletteField')).toBeFocused();
    await page.keyboard.type('Favorite');
    await expect(palette.locator('[role=option]').first()).toContainText('Favorite');
    await page.keyboard.press('Enter');
    await expect.poll(() => favorites(page, 'Paletted')).toEqual([here]);
});
