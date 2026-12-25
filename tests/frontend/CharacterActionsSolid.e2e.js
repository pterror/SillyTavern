import { test, expect } from './fixtures.js';
import { characterRows, charactersPage, chatBox, createCharacters, fromTabMenu, isFavorite, openCharactersPage, testSetup, windowTabs } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page @param {string} text */
async function search(page, text) {
    const field = charactersPage(page).locator('[id$="-character_search_bar"]');
    if (!await field.isVisible()) await charactersPage(page).locator('[data-action="search"]').click();
    await field.fill(text);
}

test('characters page: right-click selects a row; Favorite, bulk Tag and Enter act on it', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [character] = await createCharacters(page, ['Actions']);
    await openCharactersPage(page);
    await search(page, 'Actions');
    const row = page.locator(`.characters-page-rows .character_select[data-avatar="${character}"]`);
    const editing = page.locator('.characters-page [id$=-bulkEditButton]');
    await row.click({ button: 'right' });
    await expect(row.locator('.bulk_select_checkbox')).toBeChecked();
    await expect(row).toHaveClass(/character_selected/);
    await page.getByRole('menuitem', { name: 'Favorite', exact: true }).click();
    await expect.poll(() => isFavorite(page, character)).toBe(true);
    await expect(row.locator('.bulk_select_checkbox')).toHaveCount(0);
    await expect(row).toHaveClass(/is_fav/);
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

    await fromTabMenu(page, windowTabs(page).filter({ hasText: 'Characters' }).last(), 'Open another tab of this page');
    await expect(windowTabs(page).filter({ hasText: 'Characters' })).toHaveCount(2);
    await search(page, 'Paletted tab');
    await expect(row(there)).toHaveCount(0);
    await expect(selecting()).toHaveAttribute('aria-pressed', 'false');
    await selecting().click();
    await row(here).locator('input[type=checkbox]').check();

    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.locator('.commandPalette');
    await expect(palette.locator('[role=combobox]')).toBeFocused();
    await page.keyboard.type('Favorite');
    await expect(palette.locator('[role=option]').first()).toContainText('Favorite');
    await page.keyboard.press('Enter');
    await expect.poll(() => isFavorite(page, here)).toBe(true);
    expect(await isFavorite(page, there)).toBe(false);
});
