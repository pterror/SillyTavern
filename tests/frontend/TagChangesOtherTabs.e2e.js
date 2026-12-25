import { chooseTag, openTagManager, tagList, tagRow } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { characterRows, createCharacters, openCharactersPage, testSetup } from './frontent-test-utils.js';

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
        const text = await response.text();
        try { return JSON.parse(text); } catch { return text; }
    }, { path, body });
}

/** @param {string} id */
const tagBody = id => ({ tag: { id, name: id, folder_type: 'NONE', is_hidden_on_character_card: false, create_date: Date.now() } });

/** @param {import('@playwright/test').Page} page */
async function anotherWindow(page) {
    const other = await page.context().newPage();
    await testSetup.awaitST({ page: other });
    return other;
}

test.describe('tags changed in another window', () => {
    test.beforeEach(testSetup.awaitST);

    test('the tag list follows a tag that is made, renamed and deleted', async ({ page }) => {
        const id = 'tag-lifecycle';
        await openCharactersPage(page);
        await openTagManager(page);
        const other = await anotherWindow(page);
        await api(other, '/api/tags/create', tagBody(id));
        await expect(tagRow(page, id)).toBeVisible({ timeout: 15000 });
        await api(other, '/api/tags/edit', { id, patch: { name: 'renamed elsewhere' } });
        await expect(tagRow(page, id).locator('[data-part=title]')).toHaveText('renamed elsewhere', { timeout: 15000 });
        await api(other, '/api/tags/delete', { id });
        await expect(tagRow(page, id)).toHaveCount(0, { timeout: 15000 });
    });

    test('a character\'s row follows its tags as they are added, merged and removed', async ({ page }) => {
        const [character] = await createCharacters(page, ['Tagged elsewhere']);
        await openCharactersPage(page);
        const row = characterRows(page).locator(`.character_select[data-avatar="${character}"]`);
        await expect(row).toBeVisible();
        const tags = row.locator('.tags .tag');
        const other = await anotherWindow(page);
        for (const id of ['tag-from', 'tag-into']) await api(other, '/api/tags/create', tagBody(id));
        await api(other, '/api/tags/assign', { id: character, tagId: 'tag-from' });
        await expect(tags).toHaveText(['tag-from'], { timeout: 15000 });
        await api(other, '/api/tags/delete', { id: 'tag-from', mergeInto: 'tag-into' });
        await expect(tags).toHaveText(['tag-into'], { timeout: 15000 });
        await api(other, '/api/tags/unassign', { id: character, tagId: 'tag-into' });
        await expect(tags).toHaveCount(0, { timeout: 15000 });
    });

    test('a tag made and renamed here is listed once', async ({ page }) => {
        await openCharactersPage(page);
        await openTagManager(page);
        await page.getByRole('button', { name: 'New tag', exact: true }).click();
        const row = tagList(page).getByRole('option').filter({ hasText: /^New Tag/ }).first();
        await expect(row).toBeVisible({ timeout: 10000 });
        const id = String(await row.locator('[data-item]').getAttribute('data-item'));
        await chooseTag(page, id);
        const name = page.getByRole('textbox', { name: 'Name', exact: true });
        await name.fill('own rename');
        await name.press('Enter');
        await expect.poll(async () => (await api(page, '/api/tags/by-ids', { ids: [id] })).tags[0]?.name).toBe('own rename');
        await expect(tagRow(page, id)).toHaveCount(1);
        await expect(tagRow(page, id).locator('[data-part=title]')).toHaveText('own rename');
    });
});
