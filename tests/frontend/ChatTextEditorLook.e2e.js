import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

const TEXT = [
    '> quoted *line* with "words"',
    '> second quoted',
    '',
    '# Heading',
    '',
    'Plain *emphasis* and "dialogue" here.',
].join('\n');

const CONSTRUCTS = ':is(blockquote, h1, em, q, p)';

/**
 * The computed styles that make up the look of each construct a text draws, in order
 * @param {import('@playwright/test').Locator} text the element the text is drawn in
 */
function looksIn(text) {
    return text.locator(CONSTRUCTS).evaluateAll(elements => elements.map((element) => {
        const style = getComputedStyle(element);
        /** @type {Record<string, string>} */
        const look = { tag: element.tagName };
        for (const name of [
            'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
            'background-color', 'background-image',
            'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
            'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
            'color', 'text-decoration-line',
        ]) look[name] = style.getPropertyValue(name);
        return look;
    }));
}

/**
 * Each line of an editor where it is drawn, and where CodeMirror has it
 * @param {import('@playwright/test').Locator} editor the editor's `.cm-editor`
 */
function lineLayout(editor) {
    return editor.evaluate(async (dom) => {
        const lib = await import('/live-editor-lib.js');
        const view = /** @type {import('@codemirror/view').EditorView} */ (lib.view.EditorView.findFromDOM(/** @type {HTMLElement} */ (dom)));
        return [...dom.querySelectorAll('.cm-line')].map((line) => {
            const box = line.getBoundingClientRect();
            const block = view.lineBlockAt(view.posAtDOM(line));
            return { text: view.state.doc.lineAt(block.from).text, top: box.top, height: box.height, mapTop: view.documentTop + block.top, mapHeight: block.height };
        });
    });
}

/**
 * @param {import('@playwright/test').Locator} editor
 * @param {string} name
 */
async function expectLinesWhereMeasured(editor, name) {
    const lines = await lineLayout(editor);
    expect(lines.map(line => line.text), `${name}: every line is drawn`).toEqual(TEXT.split('\n'));
    for (const line of lines) {
        expect.soft(Math.abs(line.top - line.mapTop), `${name}: "${line.text}" is where CodeMirror has it`).toBeLessThan(1);
        expect.soft(Math.abs(line.height - line.mapHeight), `${name}: "${line.text}" is as tall as CodeMirror has it`).toBeLessThan(1);
    }
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.auto_save_msg_edits = false;
        // @ts-ignore
        await stTest.context().executeSlashCommandsWithOptions('/go Seraphina');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
}

test.describe('chat text editors', () => {
    test('draw a message and its reasoning as the message draws them', async ({ page }) => {
        await openChat(page);
        const id = await page.evaluate(async (text) => {
            // @ts-ignore
            const context = stTest.context();
            await context.SlashCommandParser.commands['send'].callback({}, text);
            return context.chat.length - 1;
        }, TEXT);
        const mes = page.locator(`#chat .mes[mesid="${id}"]`);
        await mes.locator('.mes_edit').click();
        await mes.locator('.mes_edit_add_reasoning').click();
        await mes.locator('.reasoning_editor .cm-content').click();
        await page.keyboard.insertText(TEXT);
        await mes.locator('.mes_edit_done').click();
        await expect(page.locator('#chat .cm-editor')).toHaveCount(0);
        await mes.locator('.mes_reasoning_details').evaluate(details => details.setAttribute('open', ''));
        await expect(mes.locator('.mes_reasoning blockquote').first()).toBeVisible();

        const renderedText = await looksIn(mes.locator('.mes_text .chat-text'));
        const renderedReasoning = await looksIn(mes.locator('.mes_reasoning .chat-text'));
        expect(renderedText.map(look => look.tag)).toEqual(['BLOCKQUOTE', 'P', 'EM', 'Q', 'H1', 'P', 'EM', 'Q']);
        expect(renderedReasoning.map(look => look.tag)).toEqual(renderedText.map(look => look.tag));

        await mes.locator('.mes_edit').click();
        const textEditor = mes.locator('.mes_text .cm-editor');
        const reasoningEditor = mes.locator('.reasoning_editor .cm-editor');
        await expect(textEditor).toBeVisible();
        await expect(reasoningEditor).toBeVisible();
        expect.soft(await looksIn(textEditor.locator('.cm-content')), 'the message editor draws as the message').toEqual(renderedText);
        expect.soft(await looksIn(reasoningEditor.locator('.cm-content')), 'the reasoning editor draws as the reasoning').toEqual(renderedReasoning);
        await expectLinesWhereMeasured(textEditor, 'message editor');
        await expectLinesWhereMeasured(reasoningEditor, 'reasoning editor');
        await mes.locator('.mes_edit_cancel').click();
    });

    test('draws the chat box as the message it sends', async ({ page }) => {
        await openChat(page);
        const box = page.locator('#chat_box .cm-editor');
        await box.locator('.cm-content').click();
        await page.keyboard.insertText(TEXT);
        const typed = await looksIn(box.locator('.cm-content'));
        await expectLinesWhereMeasured(box, 'chat box');
        await page.evaluate(async (text) => {
            // @ts-ignore
            await stTest.context().SlashCommandParser.commands['send'].callback({}, text);
        }, TEXT);
        const sent = page.locator('#chat .mes').last();
        await expect(sent.locator('.mes_text blockquote')).toBeVisible();
        const rendered = await looksIn(sent.locator('.mes_text .chat-text'));
        expect(rendered.map(look => look.tag)).toEqual(['BLOCKQUOTE', 'P', 'EM', 'Q', 'H1', 'P', 'EM', 'Q']);
        expect(typed).toEqual(rendered);
    });
});
