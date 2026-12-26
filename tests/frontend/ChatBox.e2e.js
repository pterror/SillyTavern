import { test, expect } from './fixtures.js';
import { beginWith, chatBox, createCharacters, editorSource, messagesIn, pasteInto, testSetup } from './frontent-test-utils.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */

/** @type {Record<string, (page: Page) => Promise<Locator>>} each gives an empty editor that has the focus */
const EDITORS = {
    'the text box': async (page) => {
        await chatBox(page).click();
        return chatBox(page);
    },
    'a message being edited': async (page) => {
        const message = messagesIn(page).last();
        await message.hover();
        await message.getByRole('button', { name: 'Edit', exact: true }).click();
        const editor = message.getByRole('textbox', { name: 'Edit message' });
        await expect(editor).toBeFocused();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Delete');
        return editor;
    },
};

/** @param {Page} page @param {string} where a key of EDITORS */
async function openEditor(page, where) {
    await testSetup.awaitST({ page });
    const [mira] = await createCharacters(page, ['Mira'], { greetings: ['The lamps are lit.'] });
    await beginWith(page, [mira]);
    return EDITORS[where](page);
}

/** @param {Locator} editor */
const frameOf = editor => editor.locator('xpath=ancestor::*[contains(concat(" ", @class, " "), " cm-editor ")]');

for (const where of Object.keys(EDITORS)) {
    test.describe(`writing in ${where}`, () => {
        test('the format bar shows above a selection and its bold tool applies', async ({ page }) => {
            const editor = await openEditor(page, where);
            const bar = page.locator('.format-bar');
            await page.keyboard.type('loud');
            await expect(bar).toBeHidden();
            await page.keyboard.press('ControlOrMeta+a');
            await expect(bar).toBeVisible();
            const line = await editor.locator('.cm-line').first().boundingBox();
            const shown = await bar.boundingBox();
            if (!line || !shown) throw new Error('The line or the bar has no box');
            expect(shown.y + shown.height).toBeLessThanOrEqual(line.y + 2);
            expect(line.y - (shown.y + shown.height)).toBeLessThan(24);
            await bar.locator('button[data-tool="bold"]').click();
            await expect.poll(() => editorSource(editor)).toBe('**loud**');
            await expect(editor).toBeFocused();
            await page.keyboard.press('End');
            await expect(bar).toBeHidden();
        });

        test.describe('by touch', () => {
            test.use({ hasTouch: true });

            test('the format bar stays at the bottom while writing, below the text', async ({ page }) => {
                const editor = await openEditor(page, where);
                const bar = page.locator('.format-bar');
                await editor.tap();
                await expect(bar).toBeVisible();
                const size = page.viewportSize();
                const shown = await bar.boundingBox();
                if (!size || !shown) throw new Error('The page or the bar has no box');
                expect(shown.x).toBe(0);
                expect(shown.width).toBe(size.width);
                expect(Math.abs(shown.y + shown.height - size.height)).toBeLessThan(1);
                const input = await frameOf(editor).boundingBox();
                expect(input && input.y + input.height).toBeLessThanOrEqual(shown.y + 1);
                await bar.locator('button[data-tool="bold"]').tap();
                await page.keyboard.type('loud');
                await expect.poll(() => editorSource(editor)).toBe('**loud**');
                await editor.blur();
                await expect(bar).toBeHidden();
            });
        });

        test('Ctrl+E makes the selection code', async ({ page }) => {
            const editor = await openEditor(page, where);
            await page.evaluate(async () => (await import('/scripts/view-state.js')).setViewState('enable_md_hotkeys', true));
            await page.keyboard.type('loud');
            await page.keyboard.press('Control+a');
            // The keys count once the server told the page of the setting.
            await expect(async () => {
                await page.keyboard.press('Control+e');
                expect(await editorSource(editor)).toBe('`loud`');
            }).toPass();
        });

        test('pastes as plain text; Ctrl+Alt+V switches to markdown, then HTML', async ({ page }) => {
            const editor = await openEditor(page, where);
            await pasteInto(editor, { 'text/html': '<p>Hello <b>bold</b>.</p>', 'text/plain': 'Hello bold.' });
            await expect.poll(() => editorSource(editor)).toBe('Hello bold.');
            await expect(frameOf(editor).locator('.paste-picker-toggle')).toContainText('Text only');
            await page.keyboard.press('Control+Alt+v');
            await expect.poll(() => editorSource(editor)).toBe('Hello **bold**.');
            await page.keyboard.press('Control+Alt+v');
            await expect.poll(() => editorSource(editor)).toContain('<b>bold</b>');
        });

        test('macros show as pills, with what the one at the cursor is, and toggle with Ctrl+Shift+M', async ({ page }) => {
            const editor = await openEditor(page, where);
            await page.keyboard.type('Hi {{char}}');
            const about = frameOf(editor).locator('.macro-cursor-tooltip');
            await expect(about).toContainText('{{char}}');
            await page.keyboard.type(' and');
            await expect(about).toHaveCount(0);
            const pill = editor.locator('.macro-pill-mention');
            await expect(pill).toHaveText('Mira');
            await page.keyboard.press('Control+Shift+m');
            await expect(editor.locator('.macro-pill')).toHaveCount(0);
            await page.keyboard.press('Control+Shift+m');
            await expect(pill).toHaveCount(1);
            await pill.dblclick();
            await expect(editor.locator('.macro-pill')).toHaveCount(0);
            await page.keyboard.press('End');
            await expect(pill).toHaveCount(1);
            expect(await editorSource(editor)).toBe('Hi {{char}} and');
        });

        test('@ suggests names and puts in the one picked', async ({ page }) => {
            const editor = await openEditor(page, where);
            await page.keyboard.type('hi @');
            const offered = page.locator('.cm-tooltip-autocomplete');
            await expect(offered).toBeVisible();
            await offered.getByRole('option', { name: 'Mira' }).first().click();
            await expect(editor).toContainText('Mira');
            await expect(offered).toBeHidden();
        });
    });
}

test('the text box is drawn again at once when tags are to be shown', async ({ page }) => {
    const editor = await openEditor(page, 'the text box');
    await page.keyboard.type('a <b>loud</b> word');
    const bold = editor.locator('b');
    await expect(bold).toHaveCount(1);
    await page.evaluate(() => {
        const box = /** @type {HTMLInputElement} */ (document.getElementById('encode_tags'));
        box.checked = true;
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(bold).toHaveCount(0);
    await expect(editor).toContainText('<b>loud</b>');
});
