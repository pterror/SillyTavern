import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * Mounts `textBox` on textarea `#notes_text` with its `.editor_maximize` button, in a popover at the bottom-right.
 * The popover is in the top layer because the page's own layers cover the window; the corner keeps it clear of the
 * expanded editor, which opens centered.
 * @param {import('@playwright/test').Page} page
 */
async function openNotes(page) {
    await page.evaluate(async () => {
        const { textBox } = await import('/scripts/text-box-editor.js');
        const host = document.createElement('div');
        host.popover = 'manual';
        host.style.cssText = 'inset: auto 0 0 auto; margin: 0; width: 300px;';
        const expand = document.createElement('i');
        expand.className = 'editor_maximize fa-solid fa-maximize';
        expand.dataset.for = 'notes_text';
        const source = document.createElement('textarea');
        source.id = 'notes_text';
        source.dataset.textBox = 'notes';
        source.dataset.macros = '';
        host.append(expand, source);
        document.body.append(host);
        host.showPopover();
        textBox(source);
    });
    await expect(page.locator('#notes_text + .text_box')).toBeVisible();
}

const description = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#notes_text').inputValue();

test('#customCSS: expands into .expanded_css_editor and applies edits live', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.locator('#user-settings-button .drawer-icon').click();
    const source = page.locator('#customCSS');
    const original = ':root { --expanded-css-test: 1; } /* {{user}} */';
    await source.fill(original);
    await page.locator('.editor_maximize[data-for="customCSS"]').click();

    const editor = page.locator('.expanded_css_editor');
    const content = editor.getByRole('textbox', { name: 'Custom CSS' });
    await expect(content).toBeVisible();
    await expect(content).toHaveText(original);
    await expect(content.locator('span', { hasText: '--expanded-css-test' })).toHaveCount(1);

    const edited = original.replace(': 1', ': 2');
    await content.fill(edited);
    await expect(source).toHaveValue(edited);
    await expect(page.locator('html')).toHaveCSS('--expanded-css-test', '2');
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(source).toHaveValue(edited);
});

test.describe('textBox', () => {
    test.beforeEach(testSetup.awaitST);

    test('starts an edit in the shared editor on click', async ({ page }) => {
        await openNotes(page);
        await page.evaluate(() => {
            /** @type {HTMLTextAreaElement} */ (document.querySelector('#notes_text')).value = 'Hello world';
        });
        const box = page.locator('#notes_text + .text_box');
        await box.locator('.text_box_view').click();
        await expect(box.locator('.cm-editor')).toBeVisible();
        await page.keyboard.press('ControlOrMeta+a');
        await expect(page.locator('.format-bar button[data-tool="bold"]')).toBeVisible();
        await expect(box.locator('.text_box_view')).toBeHidden();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('!');
        expect(await description(page)).toBe('Hello world!');
        await box.locator('.fa-check').click();
        await expect(box.locator('.cm-editor')).toHaveCount(0);
        await expect(box.locator('.text_box_view')).toContainText('Hello world!');
        expect(await description(page)).toBe('Hello world!');
    });

    test('starts an edit with the edit button', async ({ page }) => {
        await openNotes(page);
        await page.evaluate(() => {
            /** @type {HTMLTextAreaElement} */ (document.querySelector('#notes_text')).value = 'Original';
        });
        const box = page.locator('#notes_text + .text_box');
        await box.locator('.fa-pencil').click();
        await expect(box.locator('.cm-editor')).toBeVisible();
        await page.keyboard.type(' changed');
        expect(await description(page)).not.toBe('Original');
        await box.locator('.fa-xmark').click();
        expect(await description(page)).toBe('Original');
        await box.locator('.fa-pencil').click();
        await expect(box.locator('.cm-editor')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(box.locator('.cm-editor')).toHaveCount(0);
    });

    test('updates an open editor on outside value writes without replacing it', async ({ page }) => {
        await openNotes(page);
        const box = page.locator('#notes_text + .text_box');
        await page.evaluate(() => { document.querySelector('#notes_text').value = 'Original'; });
        await box.locator('.fa-pencil').click();
        await expect(box.locator('.cm-editor')).toBeVisible();
        await page.evaluate(() => {
            window['__promptEditor'] = document.querySelector('#notes_text + .text_box .cm-editor');
            document.querySelector('#notes_text').value = 'Outside write';
        });
        await expect(box.locator('.cm-content')).toHaveText('Outside write');
        expect(await page.evaluate(() => window['__promptEditor'] === document.querySelector('#notes_text + .text_box .cm-editor'))).toBe(true);
        await box.locator('.fa-xmark').click();
        expect(await description(page)).toBe('Original');
        await page.evaluate(() => {
            const area = document.querySelector('#notes_text');
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, 'Native input');
            area.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await expect(box.locator('.text_box_view')).toHaveText('Native input');
    });

    test('dispose removes .text_box and restores the source value property', async ({ page }) => {
        await page.evaluate(async () => {
            const { textBox } = await import('/scripts/text-box-editor.js');
            const source = document.createElement('textarea');
            source.id = 'dynamic-prompt-test';
            source.dataset.textBox = 'literal';
            source.value = 'Dynamic original';
            // Popover puts it in the top layer, above the page's layers that cover the window.
            const host = document.createElement('div');
            host.popover = 'manual';
            host.append(source);
            document.body.append(host);
            host.showPopover();
            window['__disposePrompt'] = textBox(source);
        });
        const box = page.locator('#dynamic-prompt-test + .text_box');
        await box.locator('.fa-pencil').click();
        await expect(box.locator('.cm-editor')).toBeVisible();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('!');
        await page.evaluate(() => window['__disposePrompt']());
        await expect(box).toHaveCount(0);
        await expect(page.locator('#dynamic-prompt-test')).toHaveValue('Dynamic original!');
        expect(await page.locator('#dynamic-prompt-test').evaluate(source => Object.hasOwn(source, 'value'))).toBe(false);
        await page.locator('#dynamic-prompt-test').evaluate(source => source.parentElement.remove());
    });

    test('uses the shared editor when expanded', async ({ page }) => {
        await openNotes(page);
        await page.evaluate(() => {
            /** @type {HTMLTextAreaElement} */ (document.querySelector('#notes_text')).value = 'Start';
        });
        await page.locator('.editor_maximize[data-for="notes_text"]').click();
        const expanded = page.locator('.expanded_editor');
        await expect(expanded.locator('.cm-editor')).toBeVisible();
        await page.keyboard.press('ControlOrMeta+a');
        await expect(page.locator('.format-bar button[data-tool="bold"]')).toBeVisible();
        await expect(expanded.locator('textarea')).toHaveCount(0);
        await page.keyboard.press('Control+End');
        await page.keyboard.type(' more {{user}}');
        expect(await description(page)).toBe('Start more {{user}}');
        await expect(expanded.locator('.macro-pill')).toHaveCount(1);
        await page.evaluate(() => { document.querySelector('#notes_text').value = 'Outside expanded write'; });
        await expect(expanded.locator('.cm-content')).toHaveText('Outside expanded write');
        const box = await expanded.locator('.cm-editor').boundingBox();
        expect(box?.height).toBeGreaterThan(300);
        await page.locator('.editorLayer .editorLayerClose, .editorLayer [title="Restore"]').first().click();
        await expect(expanded).toHaveCount(0);
        await expect(page.locator('#notes_text + .text_box .text_box_view')).toContainText('Outside expanded write');
    });

    test('closes the expanded macro preview without closing the editor', async ({ page }) => {
        await openNotes(page);
        await page.evaluate(() => { document.querySelector('#notes_text').value = 'Hello {{user}}'; });
        await page.locator('.editor_maximize[data-for="notes_text"]').click();
        const expanded = page.locator('.expanded_editor');
        await expect(expanded.locator('.cm-content')).toBeVisible();
        await page.getByRole('button', { name: 'Preview with names filled in', exact: true }).click();
        await expect(page.locator('dialog[open] pre')).toContainText('Hello User');
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog[open] pre')).toHaveCount(0);
        await expect(expanded).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(expanded).toHaveCount(0);
        await expect(page.locator('.editorLayer')).toHaveCount(0);
    });

});
