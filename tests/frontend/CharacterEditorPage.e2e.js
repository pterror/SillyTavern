import path from 'node:path';
import { test, expect } from './fixtures.js';
import { charactersButton, openCharactersPage, testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const editorTabs = page => page.locator('.tab-strip-tab', { hasText: /^Character · / });

/** @param {import('@playwright/test').Page} page @param {string} name */
const editorTab = (page, name) => page.locator('.tab-strip-tab', { hasText: `Character · ${name}` });

/** @param {import('@playwright/test').Page} page */
const editor = page => page.locator('.page-tab[data-page="character"]:not([hidden]) .character-editor-page');

/**
 * The visible editor's `.character-editor-tab` for `tab`
 * @param {import('@playwright/test').Page} page
 * @param {string} tab a `char_info/tab` value
 */
const fieldTab = (page, tab) => editor(page).locator(`.character-editor-tab[data-tab="${tab}"]`);

/**
 * Selects the field tab and returns its visible `.cm-content`
 * @param {import('@playwright/test').Page} page
 * @param {string} tab a `char_info/tab` value
 */
async function field(page, tab) {
    await fieldTab(page, tab).click();
    return editor(page).locator(`.character-editor-panel[data-tab="${tab}"] .cm-content`).filter({ visible: true });
}

/** @param {import('@playwright/test').Page} page */
const pagerOf = page => editor(page).locator('.character-editor-greetings');

/**
 * The unhidden greeting's `.cm-content`; the pager keeps hidden editors for greetings shown before
 * @param {import('@playwright/test').Page} page
 */
const shownGreeting = page => pagerOf(page).locator('.character-editor-greeting:not([hidden]) .cm-content');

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
    await expect(editor(page).locator('.character-editor-name')).toHaveText(name);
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
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Rogue');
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
        await expect(editorTab(page, 'Rogue')).toHaveClass(/\bactive\b/);
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Rogue');
    });

    test('plain open replaces the preview tab, Ctrl open adds a kept tab, typing pins a preview', async ({ page }) => {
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

    test('characterEditor.write: rebases a stale write and keeps both edits', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        const other = await context.newPage();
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

    test('undoes and redoes field changes by keyboard and by .character-editor-undo/-redo', async ({ page }) => {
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

    test('greeting pager: types with undo, adds, moves and deletes greetings', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const greeting = await field(page, 'greeting');
        const pager = editor(page).locator('.character-editor-greetings');
        await expect(greeting).toHaveText('Hello from Rogue.');
        await expect(pager.locator('.character-editor-greeting-total')).toHaveText('/ 1');

        await caretAtEnd(greeting);
        await page.keyboard.type(' Hi.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue. Hi.']);
        await page.keyboard.press('Control+z');
        await expect(greeting).toHaveText('Hello from Rogue.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.']);

        await pager.locator('.character-editor-greeting-add').click();
        await expect(pager.locator('.character-editor-greeting-total')).toHaveText('/ 2');
        await expect(pager.locator('.character-editor-greeting-number')).toHaveValue('2');
        await shownGreeting(page).click();
        await page.keyboard.type('Second.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await page.keyboard.type(' More.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second. More.']);

        await pager.locator('.character-editor-greeting-earlier').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second. More.', 'Hello from Rogue.']);
        await expect(pager.locator('.character-editor-greeting-number')).toHaveValue('1');
        await pager.locator('.character-editor-greeting-next').click();
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');

        await pager.locator('.character-editor-greeting-delete').click();
        await page.locator('.popup-button-ok').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second. More.']);
        await expect(shownGreeting(page)).toHaveText('Second. More.');
        await expect(pager.locator('.character-editor-greeting-total')).toHaveText('/ 1');
    });

    test('holds a greeting duplicating another unsaved, with .character-editor-held linking to it', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = editor(page).locator('.character-editor-greetings');
        await pager.locator('.character-editor-greeting-add').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Hello from Rogue.');
        const held = pager.locator('.character-editor-held');
        await expect(held).toContainText('Not saved');
        await expect(held.locator('a')).toHaveText('1');
        // The add stored the first typed letter; the rest duplicates greeting 1 and is held.
        expect(await storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'H']);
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
        const pager = editor(page).locator('.character-editor-greetings');
        await pager.locator('.character-editor-greeting-next').click();
        await expect(pager.locator('.character-editor-greeting-number')).toHaveValue('2');
        await fieldTab(page, 'description').click();
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
        }, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello from Rogue.');
        await page.locator('#chat .mes[mesid="0"]').hover();
        await page.locator('#chat .mes[mesid="0"] .mes_show_greeting').click();
        await expect(editorTab(page, 'Rogue')).toHaveClass(/\bactive\b/);
        await expect(fieldTab(page, 'greeting')).toHaveAttribute('aria-selected', 'true');
        await expect(pager.locator('.character-editor-greeting-number')).toHaveValue('1');
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
    });

    test('saves depth_prompt depth and role, talkativeness and creator; undo stays in the focused field', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await field(page, 'characterNote');
        const depth = editor(page).locator('.character-editor-depth');
        await expect(depth).toHaveValue('4');
        await depth.fill('2');
        await depth.press('Enter');
        await editor(page).locator('.character-editor-role').selectOption('user');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.depth_prompt)
            .toMatchObject({ depth: 2, role: 'user' });

        await editor(page).locator('.character-editor-details > summary').click();
        await editor(page).locator('.character-editor-talkativeness input').fill('0.8');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.talkativeness).toBe(0.8);
        await editor(page).locator('.character-editor-detail[data-field="creator"] .cm-content').click();
        await page.keyboard.type('Ann');
        await expect.poll(async () => (await storedCard(page, avatar)).data.creator).toBe('Ann');

        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await storedCard(page, avatar)).data.creator).toBe('');
        // Undo in the creator field must not reach talkativeness, which is not focused.
        await page.keyboard.press('Control+z');
        await page.keyboard.type('Bo');
        await expect.poll(async () => (await storedCard(page, avatar)).data.creator).toBe('Bo');
        expect((await storedCard(page, avatar)).data.extensions.talkativeness).toBe(0.8);
        await editor(page).locator('.character-editor-talkativeness input').focus();
        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.talkativeness).not.toBe(0.8);
    });

    test('header .character-editor-fav and rename are saved; the tab title follows the name', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const fav = editor(page).locator('.character-editor-fav');
        await fav.click();
        await expect(fav).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(async () => (await storedCard(page, avatar)).fav).toBe(true);
        await fav.click();
        await expect(fav).toHaveAttribute('aria-pressed', 'false');

        await editor(page).locator('.character-editor-name').click();
        await editor(page).locator('.character-editor-rename').fill('Thief');
        await editor(page).locator('.character-editor-rename').press('Enter');
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Thief');
        await expect(editorTab(page, 'Thief')).toHaveCount(1);
        await expect.poll(async () => (await storedCard(page, avatar)).name).toBe('Thief');
    });

    test('.character-editor-delete deletes the character and closes its tabs', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await expect(editorTabs(page)).toHaveCount(1);
        await editor(page).locator('.character-editor-delete').click();
        await page.locator('.popup-button-ok').click();
        await expect(editorTabs(page)).toHaveCount(0);
        await expect.poll(() => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const body = JSON.stringify({ avatar_url: avatar });
            return (await fetch('/api/characters/get', { method: 'POST', headers, body })).status;
        }, avatar)).not.toBe(200);
    });

    test('.character-editor-more export_json and duplicate act on the edited character', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const more = editor(page).locator('.character-editor-more');
        const download = page.waitForEvent('download');
        await more.selectOption('export_json');
        const json = JSON.parse(await (await download).createReadStream().then(async (stream) => {
            let text = '';
            for await (const chunk of stream) text += chunk;
            return text;
        }));
        expect(json.data.name).toBe('Rogue');

        const duplicated = page.waitForResponse(r => new URL(r.url()).pathname === '/api/characters/duplicate');
        await more.selectOption('duplicate');
        await page.locator('.popup-button-ok').click();
        const response = await duplicated;
        expect(response.request().postDataJSON()).toMatchObject({ avatar_url: avatar });
        expect(response.ok()).toBe(true);
    });

    test('saves tags, world link and {{original}} system_prompt; shows token counts', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await expect(editor(page).locator('.character-editor-totals')).toContainText('Tokens');
        await field(page, 'description');
        await expect(editor(page).locator('.character-editor-panel[data-tab="description"] .character-editor-count'))
            .toContainText('tokens');

        const tagInput = editor(page).locator('.character-editor-tags input');
        await tagInput.click();
        await tagInput.fill('outlaw');
        await page.locator('.st-autocomplete-menu:visible [role="option"]').first().click();
        await expect(editor(page).locator('.character-editor-tags')).toContainText('outlaw');
        await expect.poll(() => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const body = JSON.stringify({ format: 'json', avatar_url: avatar });
            return (await (await fetch('/api/characters/export', { method: 'POST', headers, body })).json()).data.tags;
        }, avatar), { message: 'export data.tags carries the app\'s tags' }).toEqual(['outlaw']);

        await editor(page).locator('.character-editor-world-link > summary').click();
        await editor(page).locator('.character-editor-world-primary').selectOption('Eldoria');
        await expect.poll(async () => (await storedCard(page, avatar)).data.extensions.world).toBe('Eldoria');
        await expect(editor(page).locator('.character-editor-world')).toBeEnabled();

        await field(page, 'mainPrompt');
        const original = editor(page).locator('.character-editor-panel[data-field="system_prompt"] .character-editor-original input');
        await original.check();
        await expect.poll(async () => (await storedCard(page, avatar)).data.system_prompt).toBe('{{original}}\n');
        await original.uncheck();
        await expect.poll(async () => (await storedCard(page, avatar)).data.system_prompt).toBe('');
    });

    test('avatar upload opens the cropper and posts /api/characters/crop', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        const chooser = page.waitForEvent('filechooser');
        await editor(page).locator('.character-editor-avatar-button').click();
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
        await expect(editor(page).locator('.character-editor-undo')).toBeDisabled();
        await expect(editor(page).locator('.character-editor-redo')).toBeEnabled();
        expect((await storedCard(page, avatar)).data.personality).toBe('Quiet.');

        // After a field tab switch, the header undo acts on the shown tab's field.
        await fieldTab(page, 'personality').click();
        await editor(page).locator('.character-editor-undo').click();
        await expect.poll(async () => (await storedCard(page, avatar)).data.personality).toBe('');
        expect(await storedDescription(page, avatar)).toBe('A rogue.');
    });

    test('pager undo/redo covers greeting add, move and delete, apart from greeting text undo', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.');
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = pagerOf(page);
        const number = pager.locator('.character-editor-greeting-number');
        await pager.locator('.character-editor-greeting-add').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Second.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await pager.locator('.character-editor-greeting-earlier').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second.', 'Hello from Rogue.']);

        await number.focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await expect(number).toHaveValue('2');
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.']);
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
        await number.focus();
        await page.keyboard.press('Control+y');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second.']);
        await expect(shownGreeting(page)).toHaveText('Second.');
        await page.keyboard.press('Control+Shift+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second.', 'Hello from Rogue.']);

        await pager.locator('.character-editor-greeting-delete').click();
        await page.locator('.popup-button-ok').click();
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.']);
        await number.focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second.', 'Hello from Rogue.']);
        await expect(shownGreeting(page)).toHaveText('Second.');

        // Greeting text has its own undo history; pager undo reverts the move and keeps the text.
        await caretAtEnd(shownGreeting(page));
        await page.keyboard.type(' Hi.');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Second. Hi.', 'Hello from Rogue.']);
        await number.focus();
        await page.keyboard.press('Control+z');
        await expect.poll(() => storedGreetings(page, avatar)).toEqual(['Hello from Rogue.', 'Second. Hi.']);
    });

    test('keeps a held greeting\'s unsaved text when the pager returns to it', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.', ['Second.']);
        await edit(page, avatar);
        await field(page, 'greeting');
        const pager = pagerOf(page);
        await pager.locator('.character-editor-greeting-next').click();
        await shownGreeting(page).click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('Hello from Rogue.');
        const held = pager.locator('.character-editor-held');
        await expect(held).toContainText('Not saved');

        await pager.locator('.character-editor-greeting-prev').click();
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
        await expect(held).toHaveCount(0);
        await pager.locator('.character-editor-greeting-next').click();
        await expect(pager.locator('.character-editor-greeting-number')).toHaveValue('2');
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');
        await expect(held).toContainText('Not saved');
        expect((await storedGreetings(page, avatar))[1]).not.toBe('Hello from Rogue.');
    });

    test('characterEditor.greetingWrite: rebases a stale write after the pager moved away', async ({ page, context }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Rogue', 'A rogue.', ['Second.']);
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        await edit(page, avatar);
        await edit(other, avatar);
        for (const each of [page, other]) {
            await each.bringToFront();
            await field(each, 'greeting');
            await pagerOf(each).locator('.character-editor-greeting-next').click();
            await expect(shownGreeting(each)).toHaveText('Second.');
        }

        // Hold `page`'s greetingWrite until `other`'s overlapping write is stored, so `page`'s arrives stale
        /** @type {(() => void) | null} */
        let release = null;
        const released = new Promise(resolve => { release = () => resolve(undefined); });
        let held = 0;
        /** @type {string[]} */
        const outcomes = [];
        await page.route('**/api/ui/action', async (route) => {
            if (route.request().postDataJSON()?.type !== 'characterEditor.greetingWrite') return route.continue();
            if (held++ === 0) await released;
            const response = await route.fetch();
            outcomes.push(Object.keys((await response.json()).outcome ?? {})[0] ?? '');
            await route.fulfill({ response });
        });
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
        await pagerOf(page).locator('.character-editor-greeting-prev').click();
        await expect(shownGreeting(page)).toHaveText('Hello from Rogue.');

        await retype(other, 'First');
        await expect.poll(async () => (await storedGreetings(page, avatar))[1]).toBe('First.');
        /** @type {() => void} */ (/** @type {unknown} */ (release))();

        await expect.poll(async () => (await storedGreetings(page, avatar))[1]).toMatch(/^(LastFirst|FirstLast)\.$/);
        expect(outcomes[0]).toBe('stale');
        const final = (await storedGreetings(page, avatar))[1];
        await page.bringToFront();
        await pagerOf(page).locator('.character-editor-greeting-next').click();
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
        await pagerOf(page).locator('.character-editor-greeting-next').click();
        await expect(shownGreeting(page)).toHaveText('Second.');
        await other.bringToFront();
        await field(other, 'greeting');
        await pagerOf(other).locator('.character-editor-greeting-prev').click();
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

    test('.character-editor-more source is enabled only with extensions.github_repo', async ({ page }) => {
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
        const source = editor(page).locator('.character-editor-more option[value="source"]');
        await expect(source).toBeDisabled();
        await edit(page, sourced);
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Bard');
        await expect(source).toBeEnabled();
    });

    test('shows .character-editor-token-warning for a card over half the context size', async ({ page }) => {
        await testSetup.awaitST({ page });
        const small = await newCharacter(page, 'Rogue', 'A rogue.');
        const large = await newCharacter(page, 'Sage', 'The sage speaks at length. '.repeat(4000));
        await edit(page, small);
        await expect(editor(page).locator('.character-editor-totals')).toContainText('Tokens');
        await expect(editor(page).locator('.character-editor-token-warning')).toHaveCount(0);
        await edit(page, large);
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Sage');
        await expect(editor(page).locator('.character-editor-token-warning')).toBeVisible();
        await expect(editor(page).locator('.character-editor-totals')).toHaveClass(/\bneutral_warning\b/);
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
        await expect(editor(page).locator('.character-editor-new-name')).toBeVisible();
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

        await editor(page).locator('.character-editor-new-name').fill('Bard');
        await editor(page).locator('.character-editor-new-name').blur();
        await expect(editorTab(page, 'Bard')).toHaveCount(1);
        await (await field(page, 'description')).click();
        await page.keyboard.type('A bard.');
        await expect(editor(page).locator('.character-editor-undo')).toBeEnabled();
        await page.keyboard.press('Control+z');
        await expect(await field(page, 'description')).not.toContainText('A bard.');
        await (await field(page, 'description')).click();
        await page.keyboard.type('A loud bard.');

        await field(page, 'greeting');
        await pagerOf(page).locator('.character-editor-greeting-add').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Well met!');
        await pagerOf(page).locator('.character-editor-greeting-add').click();
        await shownGreeting(page).click();
        await page.keyboard.type('Again.');
        await expect(pagerOf(page).locator('.character-editor-greeting-total')).toHaveText('/ 2');

        const tagInput = editor(page).locator('.character-editor-tags input');
        await tagInput.click();
        await tagInput.fill('minstrel');
        await page.locator('.st-autocomplete-menu:visible [role="option"]').first().click();
        await expect(editor(page).locator('.character-editor-tags')).toContainText('minstrel');

        const chooser = page.waitForEvent('filechooser');
        await editor(page).locator('.character-editor-avatar-button').click();
        await (await chooser).setFiles(path.join(process.cwd(), '..', 'default', 'content', 'user-default.png'));
        await expect(editor(page).locator('.character-editor-remove-image')).toBeVisible();
        expect(creates, 'no /api/characters/create before Create').toEqual([]);

        const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/characters/create');
        await editor(page).locator('.character-editor-create').click();
        const avatar = await (await created).text();
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Well met!');
        await expect(editorTabs(page)).toHaveCount(1);
        await editorTab(page, 'Bard').click();
        await expect(editor(page).locator('.character-editor-name')).toHaveText('Bard');
        const card = await storedCard(page, avatar);
        expect(card.data.description).toBe('A loud bard.');
        expect(await storedGreetings(page, avatar)).toEqual(['Well met!', 'Again.']);
        await expect.poll(() => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const body = JSON.stringify({ format: 'json', avatar_url: avatar });
            return (await (await fetch('/api/characters/export', { method: 'POST', headers, body })).json()).data.tags;
        }, avatar)).toEqual(['minstrel']);
        expect(listRequests.filter(body => /"(?:pageSize|limit|perPage)"\s*:\s*1000\b/.test(body))).toEqual([]);
    });

    test('survives reload; closing its tab discards it without a popup', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openNew(page);
        await editor(page).locator('.character-editor-new-name').fill('Kept');
        await editor(page).locator('.character-editor-new-name').blur();
        await (await field(page, 'description')).click();
        await page.keyboard.type('Still here.');
        await expect(editorTab(page, 'Kept')).not.toHaveClass(/\bpreview\b/);

        await page.reload();
        await testSetup.awaitST({ page });
        await editorTab(page, 'Kept').click();
        await expect(editor(page).locator('.character-editor-new-name')).toHaveValue('Kept');
        await expect(await field(page, 'description')).toHaveText('Still here.');

        await editorTab(page, 'Kept').locator('.tab-strip-close').click();
        await expect(editorTabs(page)).toHaveCount(0);
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    });
});
