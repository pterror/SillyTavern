import { test, expect } from './fixtures.js';
import { cardFieldEditor, chatBox, openInfoTab, testSetup } from './frontent-test-utils.js';
import { deleteWorld, makeWorld } from './worlds.js';

const unique = (/** @type {string} */ name) => `${name} ${Date.now()}${Math.floor(Math.random() * 1000)}`;

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
async function setAutoSave(page, on) {
    await page.evaluate(async (on) => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.auto_save_msg_edits = on;
    }, on);
}

/**
 * Opens a chat with Seraphina whose last message is the user's
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @returns {Promise<import('@playwright/test').Locator>} that message
 */
async function chatWithUserMessage(page, text) {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().executeSlashCommandsWithOptions('/go Seraphina');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    const id = await page.evaluate(async (text) => {
        // @ts-ignore
        const ctx = stTest.context();
        await ctx.SlashCommandParser.commands['send'].callback({}, text);
        return ctx.chat.length - 1;
    }, text);
    return page.locator(`#chat .mes[mesid="${id}"]`);
}

/**
 * Makes a character in the editor and leaves its editor open
 * @param {import('@playwright/test').Page} page
 */
async function createCharacter(page) {
    const name = unique('Counted');
    await page.locator('#rightNavDrawerIcon').click();
    await page.locator('#rm_button_create').click();
    await page.locator('#character_name_pole').fill(name);
    await page.locator('#create_button').evaluate(el => /** @type {HTMLElement} */ (el).click());
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
}

/**
 * The count an editor shows is the server's count of the text it holds, and follows what is typed
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} editor the element holding the editor and its bar
 */
async function expectCountOfTyping(page, editor) {
    const count = editor.locator('.chat-editor-count');
    await expect(count).toHaveCount(1);
    await expect(count).not.toHaveAttribute('aria-busy');
    await expect(count.locator('.chat-editor-count-value')).toHaveText(/^\d+$/);

    const typed = ` and ${unique('more words')} to count`;
    const counted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tokenizers/count'
        && (response.request().postData() ?? '').includes(typed));
    await editor.locator('.cm-content').focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText(typed);
    const response = await counted;
    const answer = await response.json();
    const text = await editor.locator('.cm-content').evaluate(async (element) => {
        const { view } = await import('/live-editor-lib.js');
        return view.EditorView.findFromDOM(/** @type {HTMLElement} */ (element))?.state.doc.toString();
    });
    await expect(count).not.toHaveAttribute('aria-busy');
    expect(JSON.parse(response.request().postData() ?? '{}').texts).toEqual([text]);
    await expect(count.locator('.chat-editor-count-value')).toHaveText(String(answer.counts[0]));
    expect(answer.counts[0]).toBeGreaterThan(0);
}

test.describe('every editor shows the count of its text', () => {
    test.beforeEach(testSetup.awaitST);

    test('the chat box', async ({ page }) => {
        await expect(chatBox(page)).toBeVisible();
        await expectCountOfTyping(page, page.locator('#chat_box'));
    });

    test('a message', async ({ page }) => {
        await setAutoSave(page, false);
        const mes = await chatWithUserMessage(page, 'A message to edit.');
        await mes.locator('.mes_edit').click();
        await expectCountOfTyping(page, mes.locator('.mes_editor'));
        await mes.locator('.mes_edit_cancel').click();
    });

    test('a reasoning block', async ({ page }) => {
        await setAutoSave(page, false);
        const mes = await chatWithUserMessage(page, 'Message');
        await mes.locator('.mes_edit').click();
        await mes.locator('.mes_edit_add_reasoning').click();
        await expectCountOfTyping(page, mes.locator('.reasoning_editor'));
        await mes.locator('.mes_edit_cancel').click();
    });

    test('a character field', async ({ page }) => {
        await createCharacter(page);
        await openInfoTab(page, 'description');
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await expect(cardFieldEditor(page, 'description_textarea')).toBeVisible();
        await expectCountOfTyping(page, page.locator('#charInfoTab_description .chat-editor'));
        await page.locator('.field_edit_cancel[data-for="description_textarea"]').click();
    });

    test('a prompt text box and its expanded editor', async ({ page }) => {
        await page.locator('#persona-management-button > .drawer-toggle').click();
        const box = page.locator('#persona_description + .text_box');
        await box.locator('.fa-pencil').click();
        await expectCountOfTyping(page, box.locator('.chat-editor'));
        await box.locator('.fa-xmark').click();

        await page.locator('.editor_maximize[data-for="persona_description"]').click();
        await expectCountOfTyping(page, page.locator('.expanded_editor .chat-editor'));
        await page.locator('.editorLayer .editorLayerClose, .editorLayer [title="Restore"]').first().click();
    });

    test('a prompt of the prompt manager', async ({ page }) => {
        await page.locator('#leftNavDrawerIcon').click();
        await page.evaluate(() => window['$']('#main_api').val('openai').trigger('change'));
        await expect(page.locator('#completion_prompt_manager_list')).toBeVisible();
        await page.locator('#completion_prompt_manager_list li[data-pm-identifier="main"] .prompt-manager-edit-action').click();
        const box = page.locator('#completion_prompt_manager_popup_entry_form_prompt');
        await box.getByRole('button', { name: 'Edit', exact: true }).click();
        await expectCountOfTyping(page, box.locator('.chat-editor'));
        await box.getByRole('button', { name: 'Cancel', exact: true }).click();
    });

    test('a worldbuilding entry', async ({ page }) => {
        const name = unique('Counted world');
        await makeWorld(page, name, {
            0: {
                uid: 0, key: ['Tidegate'], keysecondary: [], comment: 'The Tidegate', content: 'A stone lock.', constant: false,
                selective: true, order: 100, position: 0, depth: 4, disable: false, probability: 100, useProbability: true,
                displayIndex: 0, extensions: {},
            },
        });
        const pane = page.locator('#Worldbuilding');
        await pane.locator('.wb-card-open, .wb-region-head', { hasText: 'The Tidegate' }).first().click();
        await pane.getByRole('textbox', { name: 'Content' }).dblclick();
        await expectCountOfTyping(page, pane.locator('.wb-text .chat-editor'));
        await page.keyboard.press('Escape');
        await deleteWorld(page, name);
    });
});

/** What a count draws within the room it keeps, and what CodeMirror draws over the text */
const DRAWN_INSIDE = '.chat-editor-count *, .cm-cursorLayer, .cm-selectionLayer, .cm-cursorLayer *, .cm-selectionLayer *';

/**
 * Keeps the box of each element under `root`
 * @param {import('@playwright/test').Locator} root
 */
async function keepBoxes(root) {
    await root.evaluate((element, inside) => {
        window['keptBoxes'] = new Map([...element.querySelectorAll('*')].filter(each => !each.matches(inside)).map((each) => {
            const box = each.getBoundingClientRect();
            return [each, [box.x, box.y, box.width, box.height]];
        }));
    }, DRAWN_INSIDE);
}

/**
 * Keeps the boxes under `root` once nothing has moved there for a while
 * @param {import('@playwright/test').Locator} root
 */
async function keepSettledBoxes(root) {
    await expect.poll(async () => {
        await keepBoxes(root);
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await root.page().waitForTimeout(250);
        return movedBoxes(root);
    }).toEqual([]);
}

/**
 * @param {import('@playwright/test').Locator} root
 * @returns {Promise<string[]>} the elements under `root` whose box differs from the one kept, or that came or went
 */
async function movedBoxes(root) {
    return root.evaluate((element, inside) => {
        /** @type {Map<Element, number[]>} */
        const kept = window['keptBoxes'];
        const name = (/** @type {Element} */ each) => `${each.tagName.toLowerCase()}${each.id ? `#${each.id}` : ''}${typeof each.className === 'string' && each.className.trim() ? `.${each.className.trim().split(/\s+/).join('.')}` : ''}`;
        const moved = [];
        const now = [...element.querySelectorAll('*')].filter(each => !each.matches(inside));
        for (const each of now) {
            const box = each.getBoundingClientRect();
            const at = [box.x, box.y, box.width, box.height];
            const was = kept.get(each);
            if (!was) {
                if (box.width || box.height) moved.push(`${name(each)} came at ${at.map(Math.round)}`);
            } else if (at.some((value, i) => Math.abs(value - was[i]) > 0.5)) {
                moved.push(`${name(each)} ${was.map(Math.round)} -> ${at.map(Math.round)}`);
            }
        }
        const present = new Set(now);
        for (const [each, was] of kept) if (!present.has(each) && (was[2] || was[3])) moved.push(`${name(each)} went from ${was.map(Math.round)}`);
        return moved;
    }, DRAWN_INSIDE);
}

/**
 * Holds the answers of requests to these paths until released
 * @param {import('@playwright/test').Page} page
 * @param {string[]} paths
 */
async function holdAnswers(page, paths) {
    /** @type {import('@playwright/test').Route[]} */
    const held = [];
    let holding = true;
    const hold = (/** @type {import('@playwright/test').Route} */ route) => {
        if (holding && paths.includes(new URL(route.request().url()).pathname)) held.push(route);
        else void route.fallback();
    };
    await page.route('**/api/**', hold);
    return {
        held,
        async release() {
            holding = false;
            await Promise.all(held.splice(0).map(route => route.continue()));
            await page.unroute('**/api/**', hold);
        },
    };
}

/**
 * Holds the modifier that shows the toolbar's keys while `root`'s boxes are compared
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} root
 * @param {import('@playwright/test').Locator} toolbar
 */
async function expectHoldingKeysMovesNothing(page, root, toolbar) {
    await expect(toolbar.locator('button').first()).toBeVisible();
    await expect(toolbar.locator('button[data-keys]')).toHaveCount(0);
    await keepSettledBoxes(root);
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(modifier);
    try {
        await expect(toolbar.locator('button[data-keys]').first()).toBeVisible();
        expect(await movedBoxes(root)).toEqual([]);
    } finally {
        await page.keyboard.up(modifier);
    }
    await expect(toolbar.locator('button[data-keys]')).toHaveCount(0);
    expect(await movedBoxes(root)).toEqual([]);
    if (await page.locator('.commandCheatsheet:popover-open').count()) await page.keyboard.press('Escape');
    await expect(page.locator('.commandCheatsheet:popover-open')).toHaveCount(0);
}

test.describe('an editor keeps its layout', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('while the keys of its tools are shown', async ({ page }) => {
        await setAutoSave(page, false);
        await chatBox(page).focus();
        await expectHoldingKeysMovesNothing(page, page.locator('#form_sheld'), page.locator('#chat_box .chat-editor-toolbar'));

        const mes = await chatWithUserMessage(page, 'A message to edit.');
        await mes.locator('.mes_edit').click();
        await mes.locator('.mes_editor .cm-content').focus();
        await expectHoldingKeysMovesNothing(page, page.locator('#chat'), mes.locator('.chat-editor-toolbar'));
        await mes.locator('.mes_edit_cancel').click();

        await createCharacter(page);
        await openInfoTab(page, 'description');
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await cardFieldEditor(page, 'description_textarea').focus();
        await expectHoldingKeysMovesNothing(page, page.locator('#rm_ch_create_block'), page.locator('#charInfoTab_description .chat-editor-toolbar'));
    });

    test('while the count of a character field changes', async ({ page }) => {
        await setAutoSave(page, true);
        await createCharacter(page);
        await openInfoTab(page, 'description');
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        const editor = cardFieldEditor(page, 'description_textarea');
        await editor.focus();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Delete');
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(2000);
        await expect(page.locator('.chat-editor-count[aria-busy]')).toHaveCount(0);

        const answers = await holdAnswers(page, ['/api/tokenizers/count', '/api/characters/merge-attributes']);
        await page.keyboard.insertText('A lantern.');
        const root = page.locator('#rm_ch_create_block');
        await keepSettledBoxes(root);
        await expect.poll(() => answers.held.length, { timeout: 5000 }).toBeGreaterThan(0);
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(1500);
        await answers.release();
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(1500);
        await expect(page.locator('.chat-editor-count[aria-busy]')).toHaveCount(0);
        expect(await movedBoxes(root)).toEqual([]);
        await setAutoSave(page, false);
    });

    test('while the count of a message changes', async ({ page }) => {
        await setAutoSave(page, false);
        const mes = await chatWithUserMessage(page, 'A message to edit.');
        await mes.locator('.mes_edit').click();
        await mes.locator('.mes_editor .cm-content').focus();
        await expect(mes.locator('.chat-editor-count')).not.toHaveAttribute('aria-busy');

        const answers = await holdAnswers(page, ['/api/tokenizers/count']);
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.insertText(' More.');
        const root = page.locator('#chat');
        await keepSettledBoxes(root);
        await expect.poll(() => answers.held.length, { timeout: 5000 }).toBeGreaterThan(0);
        await answers.release();
        await expect(mes.locator('.chat-editor-count')).not.toHaveAttribute('aria-busy');
        expect(await movedBoxes(root)).toEqual([]);
        await mes.locator('.mes_edit_cancel').click();
    });
});
