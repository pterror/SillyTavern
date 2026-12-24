import { assignedTag, pickTag, tagsField } from './tag-manager-utils.js';
import fs from 'node:fs';
import path from 'node:path';
import { read as readCard } from '../../src/character-card-parser.js';
import { test, expect } from './fixtures.js';
import { betweenConnection } from './connection.js';
import { charactersButton, openCharactersPage, testSetup, windowTabs } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const editorTabs = page => windowTabs(page).filter({ hasText: /^Character · / });

/** @param {import('@playwright/test').Page} page @param {string} name */
const editorTab = (page, name) => windowTabs(page).filter({ hasText: `Character · ${name}` });

/** @param {import('@playwright/test').Page} page */
const editor = page => page.locator('.page-tab[data-page="character"]:not([hidden])');

/** The field tabs' names, by `char_info/tab` value */
const TAB_NAMES = {
    creatorNotes: 'Creator\'s Notes',
    description: 'Description',
    greeting: 'Greetings',
    mainPrompt: 'System Prompt',
    postHistoryInstructions: 'Post-History Instructions',
    personality: 'Personality summary',
    scenario: 'Scenario',
    characterNote: 'Character\'s Note',
    exampleMessages: 'Example Messages',
};

/**
 * The visible editor's field tab for `tab`
 * @param {import('@playwright/test').Page} page
 * @param {keyof typeof TAB_NAMES} tab
 */
const fieldTab = (page, tab) => editor(page).getByRole('tab', { name: TAB_NAMES[tab], exact: true });

/**
 * @param {import('@playwright/test').Locator | import('@playwright/test').Page} within
 * @param {string} name
 */
const button = (within, name) => within.getByRole('button', { name, exact: true });

/**
 * Selects the field tab and returns its text editor
 * @param {import('@playwright/test').Page} page
 * @param {keyof typeof TAB_NAMES} tab
 */
async function field(page, tab) {
    await fieldTab(page, tab).click();
    const name = tab === 'greeting' ? 'Greeting' : TAB_NAMES[tab];
    return editor(page).getByRole('textbox', { name, exact: true });
}

/** @param {import('@playwright/test').Page} page */
const pagerOf = page => editor(page);

/**
 * The shown greeting's editor; the pager keeps hidden editors for greetings shown before
 * @param {import('@playwright/test').Page} page
 */
const shownGreeting = page => editor(page).getByRole('textbox', { name: 'Greeting', exact: true });

/** @param {import('@playwright/test').Page} page @param {string} name */
const heading = (page, name) => editor(page).getByRole('heading', { name, exact: true });

/** @param {import('@playwright/test').Page} page */
const greetingNumber = page => editor(page).getByRole('spinbutton', { name: 'Greeting number', exact: true });

/** @param {import('@playwright/test').Page} page @param {string} name */
const menuItem = (page, name) => page.getByRole('menuitem', { name, exact: true });

/**
 * Opens the combobox `name` and picks `option` from its list
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} option
 */
async function choose(page, name, option) {
    const box = editor(page).getByRole('combobox', { name, exact: true });
    await box.click();
    await page.locator(`[id="${await box.getAttribute('aria-controls')}"]`).getByRole('option', { name: option, exact: true }).click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} description
 * @param {string[]} [alternates] alternate_greetings
 * @returns {Promise<string>} the character's avatar
 */
async function newCharacter(page, name, description, alternates = []) {
    return page.evaluate(async ({ name, description, alternates }) => {
        // @ts-ignore
        const context = stTest.context();
        const form = new FormData();
        form.set('ch_name', name);
        form.set('description', description);
        form.set('first_mes', `Hello from ${name}.`);
        for (const text of alternates) form.append('alternate_greetings', text);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: context.getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        const avatar = await response.text();
        await context.getCharacters();
        return avatar;
    }, { name, description, alternates });
}

/**
 * The stored `data.description`, from /api/characters/get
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
 * The stored card, from /api/characters/get
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<any>}
 */
async function storedCard(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const body = JSON.stringify({ avatar_url: avatar });
        return (await fetch('/api/characters/get', { method: 'POST', headers, body })).json();
    }, avatar);
}

/**
 * The stored greetings, in order, from /api/characters/greetings/get
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<string[]>}
 */
async function storedGreetings(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const context = stTest.context();
        const body = JSON.stringify({ avatar_url: avatar });
        const headers = context.getRequestHeaders();
        const response = await fetch('/api/characters/greetings/get', { method: 'POST', headers, body });
        return (await response.json()).greetings;
    }, avatar);
}

/**
 * Opens the editor with Edit in the character row's context menu on the Characters page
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
 * Selects the editor tab for `name` and waits for its header name
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function showEditor(page, name) {
    await editorTab(page, name).click();
    await expect(heading(page, name)).toBeVisible();
}

/**
 * Opens the editor with `newUi().characterEditor.open`, as the old page does
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function edit(page, avatar) {
    const error = await page.evaluate(async avatar => (await import('/scripts/new-ui-page.js')).newUi().characterEditor.open(avatar), avatar);
    expect(error).toBeNull();
}

/**
 * Clicks `content` and moves the caret to the end
 * @param {import('@playwright/test').Locator} content
 */
async function caretAtEnd(content) {
    await content.click();
    await content.page().keyboard.press('Control+End');
}

test.describe('character editor page', () => {
    test('opens from the Characters row menu Edit; chat menu "Edit character" shows the same tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await editFromRow(page, avatar);
        await expect(editorTab(page, 'Rogue')).toHaveCount(1);
        await expect(heading(page, 'Rogue')).toBeVisible();
        await expect(await field(page, 'description')).toHaveText('A rogue.');
        // Opening the context menu must not leave the row bulk-selected
        await expect(page.locator('.characters-page-rows .bulk_select_checkbox')).toHaveCount(0);

        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
        }, avatar);
        await expect(page.locator('#send_form')).toBeVisible();
        await page.locator('#options_button').click();
        await page.locator('.commandMenu [role=menuitem]', { hasText: 'Edit character' }).click();
        await expect(editorTabs(page)).toHaveCount(1);
        await expect(editorTab(page, 'Rogue')).toHaveAttribute('aria-selected', 'true');
        await expect(heading(page, 'Rogue')).toBeVisible();
    });

    test('plain open replaces the preview tab, Ctrl open adds a kept tab, typing pins a preview', async ({ page }) => {
        await testSetup.awaitST({ page });
        const rogue = await newCharacter(page, 'Rogue', 'A rogue.');
        const bard = await newCharacter(page, 'Bard', 'A bard.');
        await editFromRow(page, rogue);
        await expect(editorTab(page, 'Rogue').locator('[data-part=tab-label][data-tentative]')).toHaveCount(1);
        await editFromRow(page, bard);
        await expect(editorTab(page, 'Bard').locator('[data-part=tab-label][data-tentative]')).toHaveCount(1);
        await expect(editorTabs(page)).toHaveCount(1);
        await expect(await field(page, 'description')).toHaveText('A bard.');

        await editFromRow(page, rogue, { modifiers: ['Control'] });
        await expect(editorTabs(page)).toHaveCount(2);
        await expect(editorTab(page, 'Rogue').locator('[data-part=tab-label][data-tentative]')).toHaveCount(0);
        await expect(editorTab(page, 'Bard').locator('[data-part=tab-label][data-tentative]')).toHaveCount(1);

        await showEditor(page, 'Bard');
        await caretAtEnd(await field(page, 'description'));
        await page.keyboard.type(' Loud.');
        await expect(editorTab(page, 'Bard').locator('[data-part=tab-label][data-tentative]')).toHaveCount(0);
    });

    test('saves typing as it happens and restores it after reload', async ({ page }) => {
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

    test('restores each tab\'s selected field tab after reload', async ({ page }) => {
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

    test('syncs typing between two pages editing one character', async ({ page, context }) => {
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

    test('a switched tag use shows in another page at once', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        await pickTag(tagsField(page, editor(page)), 'thief');
        await expect(button(editor(other), 'thief: public')).toBeVisible();
        await button(editor(page), 'thief: public').click();
        await page.getByRole('menuitem', { name: 'Make personal on this character', exact: true }).click();
        await expect(button(editor(other), 'thief: personal on this character')).toBeVisible();
    });

    test('characterEditor.write: rebases a stale write and keeps both edits', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        const other = await context.newPage();
        const between = await betweenConnection(other);
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        const here = await field(page, 'description');
        const there = await field(other, 'description');

        // Hold `other`'s characterEditor.write until `page`'s overlapping write is stored, so `other`'s arrives stale
        /** @type {(() => void) | null} */
        let release = null;
        const released = new Promise(resolve => { release = () => resolve(undefined); });
        let held = 0;
        /** @type {string[]} */
        const outcomes = [];
        /** @type {Set<string>} */
        const writes = new Set();
        between.onAction = action => {
            if (action.type !== 'characterEditor.write') return;
            writes.add(action.id);
            if (held++ === 0) return released;
        };
        between.onAnswer = (id, answer) => {
            if (writes.has(id)) outcomes.push(Object.keys(answer.outcome ?? {})[0] ?? '');
            return true;
        };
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

    test('undoes and redoes field changes by keyboard and by the Undo and Redo buttons', async ({ page }) => {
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

        await button(editor(page), 'Undo').click();
        await expect(description).toHaveText('A rogue.');
        await button(editor(page), 'Redo').click();
        await expect(description).toHaveText('A rogue. Sly.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue. Sly.');
    });

    test('greeting pager: types with undo, adds, moves and deletes greetings', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const greeting = await field(page, 'greeting');
        const pager = pagerOf(page);
        await expect(greeting).toHaveText('Hello from Rogue.');
        await expect(editor(page).getByText('of 1', { exact: true })).toBeVisible();

        await caretAtEnd(greeting);
        await page.keyboard.type(' Hi.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue. Hi.']);
        await page.keyboard.press('Control+z');
        await expect(greeting).toHaveText('Hello from Rogue.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.']);

        await button(pager, 'New greeting').click();
        await expect(editor(page).getByText('of 2', { exact: true })).toBeVisible();
        await expect(greetingNumber(page)).toHaveValue('2');
        await shownGreeting(page).click();
        await page.keyboard.type('Second.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await page.keyboard.type(' More.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second. More.']);

        await button(pager, 'Move the greeting earlier').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second. More.', 'Hello from Rogue.']);
        await expect(greetingNumber(page)).toHaveValue('1');
        await button(pager, 'Next greeting').click();
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');

        await button(pager, 'Delete greeting').click();
        await button(page.getByRole('dialog', { name: 'Delete greeting', exact: true }), 'Delete').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second. More.']);
        await expect(shownGreeting(page)).toHaveText('Second. More.');
        await expect(editor(page).getByText('of 1', { exact: true })).toBeVisible();
    });

    test('holds a greeting duplicating another unsaved, with a note linking to it', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = pagerOf(page);
        await button(pager, 'New greeting').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Hello from Rogue.');
        const held = editor(page).getByText(/^Not saved/);
        await expect(held).toContainText('Not saved');
        await expect(button(editor(page), 'Show greeting 1')).toBeVisible();
        // The add stored some first part of the typing (how much depends on how writes coalesce); the duplicate is held.
        const [first, second, ...rest] = await storedGreetings(page, avatar);
        expect([first, rest]).toEqual(['Hello from Rogue.', []]);
        expect('Hello from Rogue.'.startsWith(second)).toBe(true);
        expect(second).not.toBe('Hello from Rogue.');
        await page.keyboard.type(' Again.');
        await expect(held).toHaveCount(0);
        const again = ['Hello from Rogue.', 'Hello from Rogue. Again.'];
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(again);
    });

    test('.mes_show_greeting opens the editor on that message\'s greeting', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.', ['Second.']);
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = pagerOf(page);
        await button(pager, 'Next greeting').click();
        await expect(greetingNumber(page)).toHaveValue('2');
        await fieldTab(page, 'description').click();
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
        }, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello from Rogue.');
        await page.locator('#chat .mes[mesid="0"]').hover();
        await page.locator('#chat .mes[mesid="0"] .mes_show_greeting').click();
        await expect(editorTab(page, 'Rogue')).toHaveAttribute('aria-selected', 'true');
        await expect(fieldTab(page, 'greeting')).toHaveAttribute('aria-selected', 'true');
        await expect(greetingNumber(page)).toHaveValue('1');
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
    });

    test('saves depth_prompt depth and role, talkativeness and creator; undo stays in the focused field', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await field(page, 'characterNote');
        const depth = editor(page).getByRole('spinbutton', { name: '@ Depth', exact: true });
        await expect(depth).toHaveValue('4');
        await depth.fill('2');
        await depth.press('Enter');
        await choose(page, 'Role', 'User');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.depth_prompt)
            .toMatchObject({ depth: 2, role: 'user' });

        await button(editor(page), 'Creator, version and talkativeness').click();
        const talkativeness = editor(page).getByRole('slider', { name: 'Talkativeness', exact: true });
        await talkativeness.focus();
        for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.talkativeness).toBe(0.8);
        await editor(page).getByRole('textbox', { name: 'Created by', exact: true }).click();
        await page.keyboard.type('Ann');
        await expect.poll(async () => (await storedCard(page, avatar)).data.creator).toBe('Ann');

        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await storedCard(page, avatar)).data.creator).toBe('');
        // Undo in the creator field must not reach talkativeness, which is not focused.
        await page.keyboard.press('Control+z');
        await page.keyboard.type('Bo');
        await expect.poll(async () => (await storedCard(page, avatar)).data.creator).toBe('Bo');
        expect((await storedCard(page, avatar)).data.extensions.talkativeness).toBe(0.8);
        // Undo acts on the focused part, though creator changed later.
        await talkativeness.focus();
        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.talkativeness).not.toBe(0.8);
        expect((await storedCard(page, avatar)).data.creator).toBe('Bo');
    });

    test('header Favorite and rename are saved; the tab title follows the name', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const fav = button(editor(page), 'Favorite');
        await fav.click();
        await expect(fav).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(async () => (await storedCard(page, avatar)).fav).toBe(true);
        await fav.click();
        await expect(fav).toHaveAttribute('aria-pressed', 'false');

        const name = editor(page).getByRole('textbox', { name: 'Name', exact: true });
        await name.fill('Thief');
        await name.press('Enter');
        await expect(heading(page, 'Thief')).toBeVisible();
        await expect(editorTab(page, 'Thief')).toHaveCount(1);
        await expect.poll(async () => (await storedCard(page, avatar)).name).toBe('Thief');
    });

    test('Delete Character deletes the character and closes its tabs', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await expect(editorTabs(page)).toHaveCount(1);
        await button(editor(page), 'Delete Character').click();
        await page.locator('.popup-button-ok').click();
        await expect(editorTabs(page)).toHaveCount(0);
        await expect.poll(() => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const body = JSON.stringify({ avatar_url: avatar });
            return (await fetch('/api/characters/get', { method: 'POST', headers, body })).status;
        }, avatar)).not.toBe(200);
    });

    test('More… Export as and Duplicate act on the edited character', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const more = button(editor(page), 'More…');
        for (const [format, extension] of [['PNG', 'png'], ['WebP', 'webp'], ['JPEG', 'jpeg']]) {
            const image = page.waitForEvent('download');
            await more.click();
            await menuItem(page, `Export as ${format}`).click();
            const file = await (await image).path();
            expect((await image).suggestedFilename()).toMatch(new RegExp(`\\.${extension}$`));
            expect(JSON.parse(readCard(fs.readFileSync(file))).data.name).toBe('Rogue');
        }
        const download = page.waitForEvent('download');
        await more.click();
        await menuItem(page, 'Export as JSON').click();
        const json = JSON.parse(await (await download).createReadStream().then(async (stream) => {
            let text = '';
            for await (const chunk of stream) text += chunk;
            return text;
        }));
        expect(json.data.name).toBe('Rogue');

        const duplicated = page.waitForResponse(r => new URL(r.url()).pathname === '/api/characters/duplicate');
        await more.click();
        await menuItem(page, 'Duplicate').click();
        await page.locator('.popup-button-ok').click();
        const response = await duplicated;
        expect(response.request().postDataJSON()).toMatchObject({ avatar_url: avatar });
        expect(response.ok()).toBe(true);
    });

    test('saves tags, world link and {{original}} system_prompt; shows token counts', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await expect(editor(page).getByText(/^~\d+ tokens \(\d+ permanent\)/)).toBeVisible();
        await field(page, 'description');
        await expect(editor(page).getByRole('tabpanel').getByText(/^~\d+ tokens$/)).toBeVisible();

        await pickTag(tagsField(page, editor(page)), 'outlaw');
        await expect(assignedTag(editor(page), 'outlaw')).toBeVisible();
        const exported = () => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const body = JSON.stringify({ format: 'json', avatar_url: avatar });
            return (await (await fetch('/api/characters/export', { method: 'POST', headers, body })).json()).data.tags;
        }, avatar);
        await expect.poll(exported, { message: 'export data.tags carries the public uses' }).toEqual(['outlaw']);
        await button(editor(page), 'outlaw: public').click();
        await page.getByRole('menuitem', { name: 'Make personal on this character', exact: true }).click();
        await expect(button(editor(page), 'outlaw: personal on this character')).toBeVisible();
        await expect.poll(exported, { message: 'a personal use stays out of the card' }).toEqual([]);
        await tagsField(page, editor(page)).press('Backspace');
        await expect(assignedTag(editor(page), 'outlaw')).toHaveCount(0);

        await button(editor(page), 'World: none').click();
        const primary = editor(page).getByRole('combobox', { name: 'Primary Lorebook', exact: true });
        await primary.fill('Eldoria');
        await page.locator(`[id="${await primary.getAttribute('aria-controls')}"]`).getByRole('option', { name: 'Eldoria', exact: true }).click();
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.world).toBe('Eldoria');
        await expect(button(editor(page), 'Open the linked world')).toBeEnabled();

        await field(page, 'mainPrompt');
        const original = editor(page).getByRole('tabpanel').getByRole('switch', { name: 'Include the default prompt first ({{original}})', exact: true });
        await original.click();
        await expect.poll(async () => (await storedCard(page, avatar)).data.system_prompt).toBe('{{original}}\n');
        await original.click();
        await expect.poll(async () => (await storedCard(page, avatar)).data.system_prompt).toBe('');
    });

    test('avatar upload opens the cropper and posts /api/characters/crop', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const chooser = page.waitForEvent('filechooser');
        await button(editor(page), 'Change the image').click();
        await (await chooser).setFiles(path.join(process.cwd(), '..', 'default', 'content', 'user-default.png'));
        await expect(page.locator('dialog.popup[open] .cropper-container')).toBeVisible();
        const cropped = page.waitForRequest(r => new URL(r.url()).pathname === '/api/characters/crop');
        await page.locator('dialog.popup[open] .popup-button-ok').click();
        expect((await cropped).postDataJSON()).toMatchObject({ avatar_url: avatar });
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.avatar_crop).toBeTruthy();
    });

    test('undo and redo act only on the focused field', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const description = await field(page, 'description');
        await caretAtEnd(description);
        await page.keyboard.type(' Sly.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue. Sly.');
        await caretAtEnd(await field(page, 'personality'));
        await page.keyboard.type('Quiet.');
        await expect.poll(async () => (await storedCard(page, avatar)).data.personality).toBe('Quiet.');

        await caretAtEnd(await field(page, 'description'));
        await page.keyboard.press('Control+z');
        await expect(description).toHaveText('A rogue.');
        await expect.poll(() => storedDescription(page, avatar)).toBe('A rogue.');
        // Description history is exhausted; undo must not touch personality, though it was typed later.
        await page.keyboard.press('Control+z');
        await expect(button(editor(page), 'Undo')).toBeDisabled();
        await expect(button(editor(page), 'Redo')).toBeEnabled();
        expect((await storedCard(page, avatar)).data.personality).toBe('Quiet.');

        // After a field tab switch, the header undo acts on the shown tab's field.
        await fieldTab(page, 'personality').click();
        await button(editor(page), 'Undo').click();
        await expect.poll(async () => (await storedCard(page, avatar)).data.personality).toBe('');
        expect(await storedDescription(page, avatar)).toBe('A rogue.');
    });

    test('pager undo/redo covers greeting add, move and delete, apart from greeting text undo', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = pagerOf(page);
        const number = greetingNumber(page);
        await button(pager, 'New greeting').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Second.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await button(pager, 'Move the greeting earlier').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second.', 'Hello from Rogue.']);

        await button(pager, 'New greeting').focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await expect(number).toHaveValue('2');
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.']);
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
        await button(pager, 'New greeting').focus();
        await page.keyboard.press('Control+y');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await expect(shownGreeting(page)).toHaveText('Second.');
        await page.keyboard.press('Control+Shift+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second.', 'Hello from Rogue.']);

        await button(pager, 'Delete greeting').click();
        await button(page.getByRole('dialog', { name: 'Delete greeting', exact: true }), 'Delete').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.']);
        await button(pager, 'New greeting').focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second.', 'Hello from Rogue.']);
        await expect(shownGreeting(page)).toHaveText('Second.');

        // Greeting text has its own undo history; pager undo reverts the move and keeps the text.
        await caretAtEnd(shownGreeting(page));
        await page.keyboard.type(' Hi.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second. Hi.', 'Hello from Rogue.']);
        await button(pager, 'New greeting').focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second. Hi.']);
    });

    test('keeps a held greeting\'s unsaved text when the pager returns to it', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.', ['Second.']);
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = pagerOf(page);
        await button(pager, 'Next greeting').click();
        await shownGreeting(page).click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('Hello from Rogue.');
        const held = editor(page).getByText(/^Not saved/);
        await expect(held).toContainText('Not saved');

        await button(pager, 'Previous greeting').click();
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
        await expect(held).toHaveCount(0);
        await button(pager, 'Next greeting').click();
        await expect(greetingNumber(page)).toHaveValue('2');
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
        await expect(held).toContainText('Not saved');
        expect((await storedGreetings(page, avatar))[1]).not.toBe('Hello from Rogue.');
    });

    test('characterEditor.greetingWrite: rebases a stale write after the pager moved away', async ({ page, context }) => {
        const between = await betweenConnection(page);
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.', ['Second.']);
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        for (const each of [page, other]) {
            await each.bringToFront();
            await field(each, 'greeting');
            await button(pagerOf(each), 'Next greeting').click();
            await expect(shownGreeting(each)).toHaveText('Second.');
        }

        // Hold `page`'s greetingWrite until `other`'s overlapping write is stored, so `page`'s arrives stale
        /** @type {(() => void) | null} */
        let release = null;
        const released = new Promise(resolve => { release = () => resolve(undefined); });
        let held = 0;
        /** @type {string[]} */
        const outcomes = [];
        /** @type {Set<string>} */
        const writes = new Set();
        between.onAction = action => {
            if (action.type !== 'characterEditor.greetingWrite') return;
            writes.add(action.id);
            if (held++ === 0) return released;
        };
        between.onAnswer = (id, answer) => {
            if (writes.has(id)) outcomes.push(Object.keys(answer.outcome ?? {})[0] ?? '');
            return true;
        };
        /**
         * Replaces "Second" in the shown greeting with `word`
         * @param {import('@playwright/test').Page} where
         * @param {string} word
         */
        const retype = async (where, word) => {
            await where.bringToFront();
            await shownGreeting(where).click();
            await where.keyboard.press('Control+Home');
            for (let i = 0; i < 6; i++) await where.keyboard.press('Shift+ArrowRight');
            await where.keyboard.type(word);
        };
        await retype(page, 'Last');
        await expect.poll(() => held).toBe(1);
        await button(pagerOf(page), 'Previous greeting').click();
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');

        await retype(other, 'First');
        await expect.poll(async () => (await storedGreetings(page, avatar))[1]).toBe('First.');
        /** @type {() => void} */ (/** @type {unknown} */ (release))();

        await expect.poll(async () => (await storedGreetings(page, avatar))[1]).toMatch(/^(LastFirst|FirstLast)\.$/);
        expect(outcomes[0]).toBe('stale');
        const final = (await storedGreetings(page, avatar))[1];
        await page.bringToFront();
        await button(pagerOf(page), 'Next greeting').click();
        await expect(shownGreeting(page)).toHaveText(final);
    });

    test('two pages keep independent greeting pager positions across reload', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.', ['Second.', 'Third.']);
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        await field(page, 'greeting');
        await button(pagerOf(page), 'Next greeting').click();
        await expect(shownGreeting(page)).toHaveText('Second.');
        await other.bringToFront();
        await field(other, 'greeting');
        await button(pagerOf(other), 'Previous greeting').click();
        await expect(shownGreeting(other)).toHaveText('Third.');

        for (const each of [page, other]) {
            await each.bringToFront();
            await each.reload();
            await testSetup.awaitST({ page: each });
            await showEditor(each, 'Rogue');
        }
        await page.bringToFront();
        await expect(shownGreeting(page)).toHaveText('Second.');
        await other.bringToFront();
        await expect(shownGreeting(other)).toHaveText('Third.');
    });

    test('More… Link to Source is enabled only with extensions.github_repo', async ({ page }) => {
        await testSetup.awaitST({ page });
        const plain = await newCharacter(page, 'Rogue', 'A rogue.');
        const sourced = await newCharacter(page, 'Bard', 'A bard.');
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            const context = stTest.context();
            const body = JSON.stringify({ avatar, data: { extensions: { github_repo: 'example/bard' } } });
            const response = await fetch('/api/characters/merge-attributes', { method: 'POST', headers: context.getRequestHeaders(), body });
            if (!response.ok) throw new Error(`merge failed: ${response.status}`);
            await context.getCharacters();
        }, sourced);
        await edit(page, plain);
        const source = menuItem(page, 'Link to Source');
        await button(editor(page), 'More…').click();
        await expect(source).toBeDisabled();
        await page.keyboard.press('Escape');
        await edit(page, sourced);
        await expect(heading(page, 'Bard')).toBeVisible();
        await button(editor(page), 'More…').click();
        await expect(source).toBeEnabled();
    });

    test('warns of the token count for a card over half the context size', async ({ page }) => {
        await testSetup.awaitST({ page });
        const small = await newCharacter(page, 'Rogue', 'A rogue.');
        const large = await newCharacter(page, 'Sage', 'The sage speaks at length. '.repeat(4000));
        await edit(page, small);
        await expect(editor(page).getByText(/^~\d+ tokens \(\d+ permanent\)/)).toBeVisible();
        await expect(editor(page).getByText(/a large card for this context/)).toHaveCount(0);
        await edit(page, large);
        await expect(heading(page, 'Sage')).toBeVisible();
        await expect(editor(page).getByRole('alert').filter({ hasText: /a large card for this context/ })).toBeVisible();
    });

    test('.format-bar offers find only in long fields', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            const context = stTest.context();
            const body = JSON.stringify({ avatar, data: { personality: 'Calm.', mes_example: '<START>Hi.' } });
            await fetch('/api/characters/merge-attributes', { method: 'POST', headers: context.getRequestHeaders(), body });
        }, avatar);
        await edit(page, avatar);
        const bar = page.locator('.format-bar');
        for (const [tab, find] of /** @type {const} */ ([['description', true], ['personality', false], ['exampleMessages', true], ['greeting', true]])) {
            const content = await field(page, tab);
            await expect(content).not.toHaveText('');
            await caretAtEnd(content);
            await page.keyboard.press('Shift+Home');
            await expect(bar.locator('button[data-tool="bold"]'), tab).toBeVisible();
            await expect(bar.locator('button[data-tool="find"]'), tab).toHaveCount(find ? 1 : 0);
        }
    });
});

test.describe('character editor page: new character', () => {
    /**
     * Opens a new character with the Characters page create button
     * @param {import('@playwright/test').Page} page
     */
    async function openNew(page) {
        await openCharactersPage(page);
        await charactersButton(page, 'create').click();
        await expect(editor(page).getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
    }

    test('Create posts /api/characters/create with fields, greetings, tags and image, then opens the chat', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openNew(page);
        const creates = [];
        const listRequests = [];
        page.on('request', request => {
            const path = new URL(request.url()).pathname;
            if (path === '/api/characters/create') creates.push(path);
            if (path === '/api/characters/query') listRequests.push(request.postData() ?? '');
        });

        await editor(page).getByRole('textbox', { name: 'Name', exact: true }).fill('Bard');
        await editor(page).getByRole('textbox', { name: 'Name', exact: true }).blur();
        await expect(editorTab(page, 'Bard')).toHaveCount(1);
        await (await field(page, 'description')).click();
        await page.keyboard.type('A bard.');
        await expect(button(editor(page), 'Undo')).toBeEnabled();
        await page.keyboard.press('Control+z');
        await expect(await field(page, 'description')).not.toContainText('A bard.');
        await (await field(page, 'description')).click();
        await page.keyboard.type('A loud bard.');

        await field(page, 'greeting');
        await button(pagerOf(page), 'New greeting').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Well met!');
        await button(pagerOf(page), 'New greeting').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Again.');
        await expect(editor(page).getByText('of 2', { exact: true })).toBeVisible();

        await pickTag(tagsField(page, editor(page)), 'minstrel');
        await expect(assignedTag(editor(page), 'minstrel')).toBeVisible();
        await pickTag(tagsField(page, editor(page)), 'secret');
        await button(editor(page), 'secret: public').click();
        await page.getByRole('menuitem', { name: 'Make personal on this character', exact: true }).click();
        await expect(button(editor(page), 'secret: personal on this character')).toBeVisible();

        const chooser = page.waitForEvent('filechooser');
        await button(editor(page), 'Choose the image').click();
        await (await chooser).setFiles(path.join(process.cwd(), '..', 'default', 'content', 'user-default.png'));
        await expect(button(editor(page), 'Remove the image')).toBeVisible();
        expect(creates, 'no /api/characters/create before Create').toEqual([]);

        const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/characters/create');
        await button(editor(page), 'Create').click();
        const avatar = await (await created).text();
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Well met!');
        await expect(editorTabs(page)).toHaveCount(1);
        await editorTab(page, 'Bard').click();
        await expect(heading(page, 'Bard')).toBeVisible();
        const card = await storedCard(page, avatar);
        expect(card.data.description).toBe('A loud bard.');
        expect(await storedGreetings(page, avatar)).toEqual(['Well met!', 'Again.']);
        await expect.poll(() => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const body = JSON.stringify({ format: 'json', avatar_url: avatar });
            return (await (await fetch('/api/characters/export', { method: 'POST', headers, body })).json()).data.tags;
        }, avatar), { message: 'the draft\'s personal use stays out of the card' }).toEqual(['minstrel']);
        await expect(button(editor(page), 'secret: personal on this character')).toBeVisible();
        expect(listRequests.filter(body => /"(?:pageSize|limit|perPage)"\s*:\s*1000\b/.test(body))).toEqual([]);
    });

    test('survives reload; closing its tab discards it without a popup', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openNew(page);
        await editor(page).getByRole('textbox', { name: 'Name', exact: true }).fill('Kept');
        await editor(page).getByRole('textbox', { name: 'Name', exact: true }).blur();
        await (await field(page, 'description')).click();
        await page.keyboard.type('Still here.');
        await expect(editorTab(page, 'Kept').locator('[data-part=tab-label][data-tentative]')).toHaveCount(0);
        await pickTag(tagsField(page, editor(page)), 'hidden-away');
        await button(editor(page), 'hidden-away: public').click();
        await page.getByRole('menuitem', { name: 'Make personal on this character', exact: true }).click();
        await expect(button(editor(page), 'hidden-away: personal on this character')).toBeVisible();

        await page.reload();
        await testSetup.awaitST({ page });
        await editorTab(page, 'Kept').click();
        await expect(editor(page).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Kept');
        await expect(await field(page, 'description')).toHaveText('Still here.');
        await expect(button(editor(page), 'hidden-away: personal on this character')).toBeVisible();

        await editorTab(page, 'Kept').locator('[data-part=close]').click();
        await expect(editorTabs(page)).toHaveCount(0);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    });
});
