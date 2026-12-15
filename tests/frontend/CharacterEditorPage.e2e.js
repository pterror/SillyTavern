import { test, expect } from './fixtures.js';
import { openCharactersPage, testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const editorTabs = page => page.locator('.tab-strip-tab', { hasText: /^Character · / });

/** @param {import('@playwright/test').Page} page @param {string} name */
const editorTab = (page, name) => page.locator('.tab-strip-tab', { hasText: `Character · ${name}` });

/** @param {import('@playwright/test').Page} page */
const editor = page => page.locator('.page-tab[data-page="character"]:not([hidden]) .character-editor-page');

/**
 * The shown editor's field tab
 * @param {import('@playwright/test').Page} page
 * @param {string} tab as `char_info/tab` names it
 */
const fieldTab = (page, tab) => editor(page).locator(`.character-editor-tab[data-tab="${tab}"]`);

/**
 * The shown editor's field of a tab, shown
 * @param {import('@playwright/test').Page} page
 * @param {string} tab as `char_info/tab` names it
 */
async function field(page, tab) {
    await fieldTab(page, tab).click();
    return editor(page).locator(`.character-editor-panel[data-tab="${tab}"] .cm-content`);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} description
 * @returns {Promise<string>} its avatar
 */
async function newCharacter(page, name, description) {
    return page.evaluate(async ({ name, description }) => {
        // @ts-ignore
        const context = stTest.context();
        const form = new FormData();
        form.set('ch_name', name);
        form.set('description', description);
        form.set('first_mes', `Hello from ${name}.`);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: context.getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        const avatar = await response.text();
        await context.getCharacters();
        return avatar;
    }, { name, description });
}

/**
 * The character's description as stored
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<string>}
 */
async function storedDescription(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const context = stTest.context();
        const response = await fetch('/api/characters/get', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
        return (await response.json()).data.description;
    }, avatar);
}

/**
 * Opens the character's editor from its row's menu in a Characters tab
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {{ modifiers?: ('Control' | 'Alt')[] }} [how]
 */
async function editFromRow(page, avatar, { modifiers = [] } = {}) {
    await openCharactersPage(page);
    await page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`).click({ button: 'right' });
    await page.locator('.commandMenu [role=menuitem]', { hasText: /^Edit$/ }).click({ modifiers });
}

/**
 * Shows the editor tab of the character named `name`
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function showEditor(page, name) {
    await editorTab(page, name).click();
    await expect(editor(page).locator('.character-editor-name')).toHaveText(name);
}

/**
 * Opens the character's editor as the old page does (`newUi().characterEditor.open`)
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function edit(page, avatar) {
    const error = await page.evaluate(async avatar => (await import('/scripts/new-ui-page.js')).newUi().characterEditor.open(avatar), avatar);
    expect(error).toBeNull();
}

/**
 * Puts the caret at the end of the field's text
 * @param {import('@playwright/test').Locator} content
 */
async function caretAtEnd(content) {
    await content.click();
    await content.page().keyboard.press('Control+End');
}

test.describe('character editor page', () => {
    test('opens from a Characters row\'s menu, and the chat menu\'s "Edit character" shows the same tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await editFromRow(page, avatar);
        await expect(editorTab(page, 'Rogue')).toHaveCount(1);
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Rogue');
        await expect(await field(page, 'description')).toHaveText('A rogue.');
        // The row the menu opened on isn't left selected
        await expect(page.locator('.characters-page-rows .bulk_select_checkbox')).toHaveCount(0);

        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
        }, avatar);
        await expect(page.locator('#send_form')).toBeVisible();
        await page.locator('#options_button').click();
        await page.locator('.commandMenu [role=menuitem]', { hasText: 'Edit character' }).click();
        await expect(editorTabs(page)).toHaveCount(1);
        await expect(editorTab(page, 'Rogue')).toHaveClass(/\bactive\b/);
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Rogue');
    });

    test('a plain open replaces the preview tab, a Ctrl open makes a kept tab, and typing keeps a preview', async ({ page }) => {
        await testSetup.awaitST({ page });
        const rogue = await newCharacter(page, 'Rogue', 'A rogue.');
        const bard = await newCharacter(page, 'Bard', 'A bard.');
        await editFromRow(page, rogue);
        await expect(editorTab(page, 'Rogue')).toHaveClass(/\bpreview\b/);
        await editFromRow(page, bard);
        await expect(editorTab(page, 'Bard')).toHaveClass(/\bpreview\b/);
        await expect(editorTabs(page)).toHaveCount(1);
        await expect(await field(page, 'description')).toHaveText('A bard.');

        await editFromRow(page, rogue, { modifiers: ['Control'] });
        await expect(editorTabs(page)).toHaveCount(2);
        await expect(editorTab(page, 'Rogue')).not.toHaveClass(/\bpreview\b/);
        await expect(editorTab(page, 'Bard')).toHaveClass(/\bpreview\b/);

        await showEditor(page, 'Bard');
        await caretAtEnd(await field(page, 'description'));
        await page.keyboard.type(' Loud.');
        await expect(editorTab(page, 'Bard')).not.toHaveClass(/\bpreview\b/);
    });

    test('typing is saved as it is typed, and is there after a reload', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await caretAtEnd(await field(page, 'description'));
        await page.keyboard.type(' Sneaky.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue. Sneaky.');

        await page.reload();
        await testSetup.awaitST({ page });
        await expect(editorTab(page, 'Rogue')).toHaveCount(1);
        await showEditor(page, 'Rogue');
        await expect(fieldTab(page, 'description')).toHaveAttribute('aria-selected', 'true');
        await expect(await field(page, 'description')).toHaveText('A rogue. Sneaky.');
    });

    test('each tab keeps the field it shows', async ({ page }) => {
        await testSetup.awaitST({ page });
        const rogue = await newCharacter(page, 'Rogue', 'A rogue.');
        const bard = await newCharacter(page, 'Bard', 'A bard.');
        await editFromRow(page, rogue, { modifiers: ['Control'] });
        await fieldTab(page, 'scenario').click();
        await editFromRow(page, bard, { modifiers: ['Control'] });
        await fieldTab(page, 'personality').click();
        await showEditor(page, 'Rogue');
        await expect(fieldTab(page, 'scenario')).toHaveAttribute('aria-selected', 'true');

        await page.reload();
        await testSetup.awaitST({ page });
        await showEditor(page, 'Rogue');
        await expect(fieldTab(page, 'scenario')).toHaveAttribute('aria-selected', 'true');
        await showEditor(page, 'Bard');
        await expect(fieldTab(page, 'personality')).toHaveAttribute('aria-selected', 'true');
    });

    test('two windows on one character show each other\'s typing as it is saved', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        const here = await field(page, 'description');
        const there = await field(other, 'description');

        await caretAtEnd(here);
        await page.keyboard.type(' Quiet.');
        await expect(there).toHaveText('A rogue. Quiet.');
        await other.bringToFront();
        await there.click();
        await other.keyboard.press('Control+Home');
        await other.keyboard.type('Truly ');
        await expect(here).toHaveText('Truly A rogue. Quiet.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('Truly A rogue. Quiet.');
    });

    test('a write over text changed meanwhile is refused, laid over it and written again, losing neither', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        const here = await field(page, 'description');
        const there = await field(other, 'description');

        // The other window's write waits until this one's, made over the same word, is stored
        /** @type {(() => void) | null} */
        let release = null;
        const released = new Promise(resolve => { release = () => resolve(undefined); });
        let held = 0;
        /** @type {string[]} */
        const outcomes = [];
        await other.route('**/api/ui/action', async (route) => {
            const body = route.request().postDataJSON();
            if (body?.type !== 'characterEditor.write') return route.continue();
            if (held++ === 0) await released;
            const response = await route.fetch();
            outcomes.push(Object.keys((await response.json()).outcome ?? {})[0] ?? '');
            await route.fulfill({ response });
        });
        await there.click();
        await other.keyboard.press('Control+Home');
        for (let i = 0; i < 2; i++) await other.keyboard.press('ArrowRight');
        for (let i = 0; i < 5; i++) await other.keyboard.press('Shift+ArrowRight');
        await other.keyboard.type('bandit');
        await expect.poll(() => held).toBe(1);

        await page.bringToFront();
        await here.click();
        await page.keyboard.press('Control+Home');
        for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
        for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
        await page.keyboard.type('thief');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A thief.');
        /** @type {() => void} */ (/** @type {unknown} */ (release))();

        await expect.poll(() => storedDescription(page, avatar)).toMatch(/^A (thiefbandit|banditthief)\.$/);
        expect(outcomes[0]).toBe('stale');
        const final = await storedDescription(page, avatar);
        await expect(here).toHaveText(final);
        await expect(there).toHaveText(final);
    });

    test('undo and redo step back and forth through the tab\'s changes, by key and by button', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const description = await field(page, 'description');
        await caretAtEnd(description);
        await page.keyboard.type(' Sly.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue. Sly.');

        await page.keyboard.press('Control+z');
        await expect(description).toHaveText('A rogue.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue.');
        await page.keyboard.press('Control+Shift+z');
        await expect(description).toHaveText('A rogue. Sly.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue. Sly.');

        await editor(page).locator('.character-editor-undo').click();
        await expect(description).toHaveText('A rogue.');
        await editor(page).locator('.character-editor-redo').click();
        await expect(description).toHaveText('A rogue. Sly.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue. Sly.');
    });
});
