import { test, expect } from './fixtures.js';
import { cardFieldEditor, chatBox, openInfoTab, testSetup, createCharacterWithInfoOpen } from './frontent-test-utils.js';

/**
 * Opens the Seraphina chat and sends `text` as a user message.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @returns {Promise<import('@playwright/test').Locator>} the sent `.mes`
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

/** @param {import('@playwright/test').Page} page */
async function createCharacter(page) {
    await createCharacterWithInfoOpen(page, 'Counted');
}

/** Excluded from layout checks: `.token-count` contents change within its reserved space, and CodeMirror's cursor/selection layers are overlays. */
const DRAWN_INSIDE = '.token-count *, .cm-cursorLayer, .cm-selectionLayer, .cm-cursorLayer *, .cm-selectionLayer *';

/**
 * Stores the bounding box of each element under `root` in `window.keptBoxes`.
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
 * Runs `keepBoxes` until no box under `root` changes for 250 ms.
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
 * @returns {Promise<string[]>} elements under `root` that moved, appeared or disappeared since `keepBoxes`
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
        // A replaced element (e.g. a framework re-render) at the same box counts as unchanged.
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
 * Asserts that holding Ctrl/Meta, which shows `button[data-keys]` in `toolbar`, moves no box under `root`.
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

test.describe('editors: no layout shift', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('when Ctrl/Meta shows .format-bar button[data-keys]', async ({ page }) => {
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
});
