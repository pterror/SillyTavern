import { test, expect } from './fixtures.js';
import { characterEditor, createCharacters, editCharacter, editorSource, stateSetting, testSetup } from './frontent-test-utils.js';

/** @typedef {import('@playwright/test').Page} Page */

const editor = (/** @type {Page} */ page) => characterEditor(page).getByRole('tabpanel', { name: 'Description', exact: true }).locator('.chat-editor').filter({ visible: true });
const content = (/** @type {Page} */ page) => editor(page).locator('.cm-content');
const text = (/** @type {Page} */ page) => editorSource(content(page));
const panel = (/** @type {Page} */ page) => editor(page).locator('.live-presets');

/** Opens the presets from the format bar, which shows for a selection. @param {Page} page */
async function openPresets(page) {
    await content(page).focus();
    await page.keyboard.press('Control+a');
    await page.getByRole('button', { name: 'Find and replace presets' }).click();
}

/**
 * Edits a character's description, with editor_toolbar set to bold, find and presets.
 * @param {Page} page
 * @param {string} description
 */
async function editDescription(page, description) {
    const [character] = await createCharacters(page, ['Search'], { fields: { description } });
    await stateSetting(page, 'editor_toolbar', ['bold', 'find', 'presets']);
    await editCharacter(page, character);
    await characterEditor(page).getByRole('tab', { name: 'Description', exact: true }).click();
    // A description with text is read until it is edited.
    await characterEditor(page).getByRole('tabpanel', { name: 'Description', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(content(page)).toBeFocused();
}

test.describe('chat-editor find and replace', () => {
    test.beforeEach(testSetup.awaitST);

    test('Ctrl+F opens .cm-search; Ctrl+Z undoes replaceAll in one step', async ({ page }) => {
        await editDescription(page,'a cat and a cat');
        await page.keyboard.press('Control+f');
        const search = editor(page).locator('.cm-search');
        await expect(search).toBeVisible();
        await search.locator('input[name="search"]').fill('cat');
        await search.locator('input[name="replace"]').fill('dog');
        await search.locator('button[name="replaceAll"]').click();
        expect(await text(page)).toBe('a dog and a dog');
        await content(page).focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe('a cat and a cat');
    });

    test('.live-presets saves the current search as a preset; Run applies it as one undo step', async ({ page }) => {
        await editDescription(page,'one — two – three');
        await page.keyboard.press('Control+f');
        const search = editor(page).locator('.cm-search');
        await search.locator('input[name="search"]').fill('[—–]');
        await search.locator('input[name="re"]').check();
        await search.locator('input[name="replace"]').fill('-');
        await openPresets(page);
        await expect(panel(page)).toBeVisible();
        await panel(page).locator('.live-presets-new-name').first().fill('Dashes');
        await panel(page).getByRole('button', { name: 'Save the current search as a preset' }).click();
        const row = panel(page).locator('.live-presets-row', { hasText: 'Dashes' });
        await expect(row).toBeVisible();
        await row.getByRole('button', { name: 'Run' }).click();
        expect(await text(page)).toBe('one - two - three');
        await row.getByRole('button', { name: 'Run' }).click();
        await expect(panel(page).locator('.live-presets-status')).toContainText('nothing to change');
        await content(page).focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe('one — two – three');
    });

    test('.live-presets saves ticked presets as a list; Run applies them in order', async ({ page }) => {
        await editDescription(page,'She *smiled* — b');
        await page.evaluate(async () => {
            const { actingSession, connected } = await import('/ui/entry.js');
            await connected.session.act(actingSession(), 'texts.savePreset', { name: 'b to x', find: 'b', flags: 'g', replace: 'x' });
        });
        await openPresets(page);
        const userRow = panel(page).locator('.live-presets-row', { hasText: 'b to x' });
        await expect(userRow).toBeVisible();
        await panel(page).locator('.live-presets-row', { hasText: 'Remove italics' }).locator('.live-presets-tick').check();
        await userRow.locator('.live-presets-tick').check();
        await panel(page).locator('.live-presets-new-list').fill('Both');
        await panel(page).getByRole('button', { name: 'Save the ticked presets as a list' }).click();
        const listRow = panel(page).locator('.live-presets-row', { hasText: 'Both' });
        await expect(listRow).toBeVisible();
        await listRow.getByRole('button', { name: 'Run' }).click();
        expect(await text(page)).toBe('She smiled — x');
    });

    test('runs a built-in preset; Escape closes .live-presets and keeps the editor focused', async ({ page }) => {
        await editDescription(page,'She said “hi” — loudly.');
        await openPresets(page);
        await panel(page).locator('.live-presets-row', { hasText: 'Typography to plain characters' }).getByRole('button', { name: 'Run' }).click();
        expect(await text(page)).toBe('She said "hi" - loudly.');
        await panel(page).getByRole('button', { name: 'Close' }).focus();
        await page.keyboard.press('Escape');
        await expect(panel(page)).toHaveCount(0);
        await expect(editor(page)).toBeVisible();
        await expect(content(page)).toBeFocused();
    });
});
