import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

async function showSearch(page, text) {
    await openCharactersPage(page);
    if (!await page.locator('.characters-page [id$="-character_search_bar"]').isVisible()) await page.locator('.characters-page [data-action="search"]').click();
    await page.locator('.characters-page [id$="-character_search_bar"]').fill(text);
}

test('characters page: right-click selects a .character_select row; Favorite, bulk Tag and Enter act on it', async ({ page }) => {
    await testSetup.awaitST({ page });
    const name = 'Actions';
    const avatar = await page.evaluate(async name => {
        const form = new FormData(); form.set('ch_name', name);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: window['stTest'].context().getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create: ${response.status}`);
        return response.text();
    }, name);
    await showSearch(page, name);
    const row = page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);
    await expect(row).toBeVisible();
    await row.click({ button: 'right' });
    await expect(page.locator('#character_context_menu')).toHaveCount(0);
    await expect(row.locator('.bulk_select_checkbox')).toBeChecked();
    await expect(row).toHaveClass(/character_selected/);
    await page.getByRole('menuitem', { name: 'Favorite', exact: true }).click();
    await expect.poll(() => page.evaluate(async avatar => {
        const response = await fetch('/api/characters/get', { method: 'POST', headers: window['stTest'].context().getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
        const fav = (await response.json()).fav;
        return fav === true || fav === 'true';
    }, avatar)).toBe(true);
    await expect(row.locator('.bulk_select_checkbox')).toHaveCount(0);
    await expect(row).toHaveClass(/is_fav/);
    await page.locator('.characters-page [id$=-bulkEditButton]').click();
    await row.locator('input[type=checkbox]').check();
    await page.getByRole('button', { name: 'Actions for selected characters', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Duplicate', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Tag', exact: true }).click();
    await expect(page.locator('dialog[id$=-bulk_tag_shadow_popup]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[id$=-bulk_tag_shadow_popup]')).toHaveCount(0);
    await expect(page.locator('.characters-page [id$=-bulkEditButton]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.characters-page [id$=-bulkEditButton]')).toBeEnabled();
    await row.focus();
    await row.press('Enter');
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/character-store.js')).this_avatar)).toBe(avatar);
});

test('characters page: clicking a .group_select row missing from groupsStore opens the group', async ({ page }) => {
    await testSetup.awaitST({ page });
    const name = 'GroupAction';
    const id = await page.evaluate(async name => {
        const response = await fetch('/api/groups/create', { method: 'POST', headers: window['stTest'].context().getRequestHeaders(), body: JSON.stringify({ name, members: [] }) });
        if (!response.ok) throw new Error(`group: ${response.status}`);
        const id = String((await response.json()).id);
        const { groupsStore } = await import('/scripts/group-store.js');
        groupsStore.remove(id);
        return id;
    }, name);
    await showSearch(page, name);
    await page.locator(`.characters-page-rows .group_select[data-id="${id}"]`).click();
    await expect(page.locator('#rm_group_chat_name')).toHaveValue(name);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).selected_group)).toBe(id);
});
