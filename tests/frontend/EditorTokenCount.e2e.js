import { test, expect } from './fixtures.js';
import { cardFieldEditor, chatBox, openInfoTab, personasPage, testSetup, charactersButton, openCharactersPage } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
async function setAutoSave(page, on) {
    await page.evaluate(async (on) => {
        (await import('/scripts/view-state.js')).setViewState('auto_save_msg_edits', on);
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
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    const id = await page.evaluate(async (text) => {
        // @ts-ignore
        const ctx = stTest.context();
        await ctx.sendMessageAsUser(text);
        return ctx.chat.length - 1;
    }, text);
    return page.locator(`#chat .mes[mesid="${id}"]`);
}

/**
 * Makes a character in the editor and leaves its editor open
 * @param {import('@playwright/test').Page} page
 */
async function createCharacter(page) {
    const name = 'Counted';
    await openCharactersPage(page);
    await charactersButton(page, 'create').click();
    await page.locator('#character_name_pole').fill(name);
    await page.locator('#create_button').evaluate(el => /** @type {HTMLElement} */ (el).click());
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
}

/** What a count draws within the room it keeps, and what CodeMirror draws over the text */
const DRAWN_INSIDE = '.token-count *, .cm-cursorLayer, .cm-selectionLayer, .cm-cursorLayer *, .cm-selectionLayer *';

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
        /** @type {string[]} */
        const came = [];
        /** @type {string[]} */
        const went = [];
        const now = [...element.querySelectorAll('*')].filter(each => !each.matches(inside));
        for (const each of now) {
            const box = each.getBoundingClientRect();
            const at = [box.x, box.y, box.width, box.height];
            const was = kept.get(each);
            if (!was) {
                if (box.width || box.height) came.push(`${name(each)} at ${at.map(Math.round)}`);
            } else if (at.some((value, i) => Math.abs(value - was[i]) > 0.5)) {
                moved.push(`${name(each)} ${was.map(Math.round)} -> ${at.map(Math.round)}`);
            }
        }
        const present = new Set(now);
        for (const [each, was] of kept) if (!present.has(each) && (was[2] || was[3])) went.push(`${name(each)} at ${was.map(Math.round)}`);
        // An element drawn again in its place, as a framework redraws it, takes the box the one before had.
        for (const box of came) {
            const same = went.indexOf(box);
            if (same === -1) moved.push(`${box} came`);
            else went.splice(same, 1);
        }
        for (const box of went) moved.push(`${box} went`);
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
 * Holds the modifier that shows the formatting bar's keys while `root`'s boxes are compared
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

/**
 * Types into the focused editor with the answer to its save held, then lets the answer bring the count of what was typed
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} root
 * @param {string} save the path of the request that saves the text
 * @param {import('@playwright/test').Locator} slot where the text's count is drawn
 */
async function expectCountChangeMovesNothing(page, root, save, slot) {
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('A lantern.');
    await expect(slot.locator('.token-count')).not.toHaveAttribute('aria-busy', { timeout: 10000 });
    const answers = await holdAnswers(page, [save]);
    await page.keyboard.insertText(' It burns all night.');
    await expect(slot.locator('.token-count')).toHaveAttribute('aria-busy');
    await keepSettledBoxes(root);
    await expect.poll(() => answers.held.length, { timeout: 10000 }).toBeGreaterThan(0);
    const before = await slot.locator('.token-count').textContent();
    await answers.release();
    await expect(slot.locator('.token-count')).not.toHaveAttribute('aria-busy', { timeout: 10000 });
    await expect(slot.locator('.token-count')).not.toHaveText(before ?? '');
    expect(await movedBoxes(root)).toEqual([]);
}

test.describe('an editor keeps its layout', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('while the keys of its tools are shown', async ({ page }) => {
        const bar = page.locator('.format-bar');
        await chatBox(page).focus();
        await page.keyboard.insertText('Held.');
        await page.keyboard.press('ControlOrMeta+a');
        await expectHoldingKeysMovesNothing(page, page.locator('#form_sheld'), bar);

        const mes = await chatWithUserMessage(page, 'A message to edit.');
        await mes.locator('.mes_edit').click();
        await mes.locator('.mes_editor .cm-content').focus();
        await page.keyboard.press('ControlOrMeta+a');
        await expectHoldingKeysMovesNothing(page, page.locator('#chat'), bar);
        await mes.locator('.mes_edit_cancel').click();

        await createCharacter(page);
        await openInfoTab(page, 'description');
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await cardFieldEditor(page, 'description_textarea').focus();
        await page.keyboard.insertText('Held.');
        await page.keyboard.press('ControlOrMeta+a');
        await expectHoldingKeysMovesNothing(page, page.locator('#rm_ch_create_block'), bar);
    });

    test('while an edit of a character field starts and ends', async ({ page }) => {
        await createCharacter(page);
        for (const [tab, id] of [['description', 'description_textarea'], ['greeting', 'greeting_field']]) {
            await openInfoTab(page, tab);
            const header = page.locator(`#${id}_controls`).locator('xpath=..');
            await expect(page.locator(`.field_edit_toggle[data-for="${id}"]`)).toBeVisible();
            await keepSettledBoxes(header);
            await page.locator(`.field_edit_toggle[data-for="${id}"]`).click();
            await expect(cardFieldEditor(page, id)).toBeVisible();
            expect(await movedBoxes(header)).toEqual([]);
            await page.locator(`.field_edit_cancel[data-for="${id}"]`).click();
            await expect(cardFieldEditor(page, id)).toHaveCount(0);
            expect(await movedBoxes(header)).toEqual([]);
        }
    });

    test('while the count of a character field changes', async ({ page }) => {
        await setAutoSave(page, true);
        await createCharacter(page);
        await openInfoTab(page, 'description');
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await cardFieldEditor(page, 'description_textarea').focus();
        const root = page.locator('#rm_ch_create_block');
        await expectCountChangeMovesNothing(page, root, '/api/characters/merge-attributes', page.locator('#charInfoTab_description .character_field_count'));
    });

    test('while the count of a prompt text box changes', async ({ page }) => {
        await page.locator('#rail [data-command="page.open.personas"]').click();
        const personas = personasPage(page);
        await personas.locator('.persona-row').first().click();
        await expect(personas.locator('.persona-row').first()).toHaveClass(/persona-in-use/);
        const box = personas.locator('.persona-description-box');
        await box.locator('.fa-pencil').click();
        await box.locator('.cm-content').focus();
        await expectCountChangeMovesNothing(page, personas, '/api/tokenizers/count', box.locator('.text_box_count'));
    });
});
