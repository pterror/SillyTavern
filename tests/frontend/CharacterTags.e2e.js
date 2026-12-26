import { assignedTag, pickTag, tagsField } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { act, characterEditor, charactersPage, createAndEdit, createCharacters, createTag, editCharacter, openCharactersPage, setList, storedListSetting, testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page @param {string} character id */
const rowTags = (page, character) => charactersPage(page).locator(`.character_select[data-avatar="${character}"] .tags .tag`);
/** @param {import('@playwright/test').Page} page */
const bar = page => charactersPage(page).locator('.rm_tag_filter');
/** @param {import('@playwright/test').Page} page @param {string} id */
const pill = (page, id) => bar(page).locator(`.tag[data-tag-id="${id}"]`);

/** @param {import('@playwright/test').Page} page */
async function openBar(page) {
    await openCharactersPage(page);
    const toggle = bar(page).locator('.showTagList');
    if (!(await toggle.evaluate(el => el.classList.contains('selected')))) await toggle.click();
}

test('a row follows its character’s tags as another window changes them', async ({ page, context }) => {
    await testSetup.awaitST({ page });
    const [character] = await createCharacters(page, ['Tagged elsewhere']);
    await openCharactersPage(page);
    const other = await context.newPage();
    await testSetup.awaitST({ page: other });
    const from = await createTag(other, 'from', { on: [character] });
    await expect(rowTags(page, character)).toHaveText(['from'], { timeout: 15000 });
    const into = await createTag(other, 'into');
    await act(other, 'tags.delete', { id: from, mergeInto: into });
    await expect(rowTags(page, character)).toHaveText(['into'], { timeout: 15000 });
    await act(other, 'tags.unassign', { character, id: into });
    await expect(rowTags(page, character)).toHaveCount(0, { timeout: 15000 });
});

test('the editor adds a tag there is, makes one there is not, and takes one off', async ({ page }) => {
    await testSetup.awaitST({ page });
    await createTag(page, 'Zebra Stripes');
    const character = await createAndEdit(page, 'Edited');
    const editor = characterEditor(page);
    const field = tagsField(page);
    await field.fill('bra str');
    const found = page.locator(`[id="${await field.getAttribute('aria-controls')}"]`);
    await expect(found.getByRole('option', { name: 'Zebra Stripes', exact: true })).toBeVisible();
    await pickTag(field, 'Zebra Stripes');
    await expect(assignedTag(editor, 'Zebra Stripes')).toBeVisible();
    await pickTag(field, 'made here');
    await expect(assignedTag(editor, 'made here')).toBeVisible();

    await openCharactersPage(page);
    await expect(rowTags(page, character)).toHaveCount(2);
    await editCharacter(page, character);
    await assignedTag(editor, 'made here').click();
    await expect(assignedTag(editor, 'made here')).toHaveCount(0);
    await openCharactersPage(page);
    await expect(rowTags(page, character)).toHaveText(['Zebra Stripes']);
});

test('several characters get and lose tags together', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [first, second] = await createCharacters(page, ['BulkTag 1', 'BulkTag 2']);
    await createTag(page, 'Shared', { on: [first, second] });
    await createTag(page, 'Own', { on: [first] });
    await createTag(page, 'Added');
    await setList(page, { search: 'BulkTag', sort: 'name:asc' });
    await expect(rowTags(page, first)).toHaveCount(2);

    const list = charactersPage(page);
    await list.locator('[id$=-bulkEditButton]').click();
    await list.locator('[id$=-bulkSelectAllButton]').click();
    await page.getByRole('button', { name: 'Actions for selected characters', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Tag', exact: true }).click();
    const shared = page.locator('[id$=-bulkTagList] .tag');
    await expect(page.locator('[id$=-bulk_tags_avatars_block] .avatar')).toHaveCount(2);
    await expect(shared).toHaveText(['Shared']);

    await pickTag(page.getByRole('combobox', { name: 'Add a tag', exact: true }), 'Added');
    await expect(shared).toHaveCount(2);
    await expect(rowTags(page, second)).toHaveCount(2);
    await shared.filter({ hasText: 'Shared' }).locator('.tag_remove').click();
    await expect(shared).toHaveText(['Added']);
    await page.locator('[id$=-bulk_tag_popup_remove_mutual]').click();
    await expect(shared).toHaveCount(0);
    await expect(rowTags(page, second)).toHaveCount(0);
    await expect(rowTags(page, first)).toHaveText(['Own']);
    await page.locator('[id$=-bulk_tag_popup_reset]').click();
    await expect(rowTags(page, first)).toHaveCount(0);
});

test('a duplicate has the tags of its character', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [character] = await createCharacters(page, ['Copied']);
    await createTag(page, 'one', { on: [character] });
    await createTag(page, 'two', { on: [character] });
    await setList(page, { search: 'Copied' });
    await act(page, 'characters.duplicate', { character });
    const rows = charactersPage(page).locator('.characters-page-rows .character_select');
    await expect(rows).toHaveCount(2);
    for (const at of [0, 1]) await expect(rows.nth(at).locator('.tags .tag')).toHaveCount(2);
});

test.describe('the tag bar', () => {
    test('has the tags in use, and gets those that come into use elsewhere', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const [character] = await createCharacters(page, ['Bar']);
        const used = await createTag(page, 'bar used', { on: [character] });
        const unused = await createTag(page, 'bar unused');
        await openBar(page);
        await expect(pill(page, used)).toBeVisible();
        await expect(pill(page, unused)).toHaveCount(0);
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await act(other, 'tags.assign', { character, name: 'bar unused' });
        await expect(pill(page, unused)).toBeVisible({ timeout: 15000 });
    });

    test('a filter on a tag that is deleted goes, and says so', async ({ page }) => {
        await testSetup.awaitST({ page });
        const [character] = await createCharacters(page, ['Bar']);
        const kept = await createTag(page, 'bar kept', { on: [character] });
        const deleted = await createTag(page, 'bar deleted', { on: [character] });
        await setList(page, { tags: { include: [kept, deleted] } });
        await act(page, 'tags.delete', { id: deleted, mergeInto: null });
        await openBar(page);
        await expect(page.locator('[data-kit="notices"]')).toContainText('A tag that the list was filtered by is gone, and so is that filter.');
        await expect(pill(page, kept)).toHaveClass(/selected/);
        await expect(pill(page, deleted)).toHaveCount(0);
        await expect.poll(async () => (await storedListSetting(page, 'tag_filters'))?.selected).toEqual([kept]);
    });
});

test('a tag’s name that is cut off is shown in full on hover', async ({ page }) => {
    await testSetup.awaitST({ page });
    const long = 'A tag with a very long name that cannot fit in the row';
    const [character] = await createCharacters(page, ['Tooltip']);
    await createTag(page, long, { on: [character] });
    await createTag(page, 'short', { on: [character] });
    await setList(page, { search: 'Tooltip' });
    const longTag = rowTags(page, character).filter({ hasText: long });
    const shortTag = rowTags(page, character).filter({ hasText: 'short' });
    expect(await longTag.locator('.tag_name').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await longTag.hover();
    await expect(longTag).toHaveAttribute('title', long);
    await shortTag.hover();
    expect(await shortTag.getAttribute('title')).toBeNull();
});
