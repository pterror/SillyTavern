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
 * Computed styles of each CONSTRUCTS element under `text`, in document order.
 * @param {import('@playwright/test').Locator} text rendered text container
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
 * Each .cm-line's text with its DOM top/height and CodeMirror lineBlockAt top/height (mapTop, mapHeight).
 * @param {import('@playwright/test').Locator} editor `.cm-editor` element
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
    expect(lines.map(line => line.text), `${name}: every line has a .cm-line`).toEqual(TEXT.split('\n'));
    for (const line of lines) {
        expect.soft(Math.abs(line.top - line.mapTop), `${name}: "${line.text}" top matches lineBlockAt`).toBeLessThan(1);
        expect.soft(Math.abs(line.height - line.mapHeight), `${name}: "${line.text}" height matches lineBlockAt`).toBeLessThan(1);
    }
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        (await import('/scripts/view-state.js')).setViewState('auto_save_msg_edits', false);
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
}

test.describe('chat text editor styles', () => {
    test('message and reasoning editors match .mes_text and .mes_reasoning', async ({ page }) => {
        await openChat(page);
        const id = await page.evaluate(async (text) => {
            // @ts-ignore
            const context = stTest.context();
            await context.sendMessageAsUser(text);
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
        expect.soft(await looksIn(textEditor.locator('.cm-content')), 'message editor styles match .mes_text').toEqual(renderedText);
        expect.soft(await looksIn(reasoningEditor.locator('.cm-content')), 'reasoning editor styles match .mes_reasoning').toEqual(renderedReasoning);
        await expectLinesWhereMeasured(textEditor, 'message editor');
        await expectLinesWhereMeasured(reasoningEditor, 'reasoning editor');
        await mes.locator('.mes_edit_cancel').click();
    });

    test('#chat_box editor matches the sent message', async ({ page }) => {
        await openChat(page);
        const box = page.locator('#chat_box .cm-editor');
        await box.locator('.cm-content').click();
        await page.keyboard.insertText(TEXT);
        const typed = await looksIn(box.locator('.cm-content'));
        await expectLinesWhereMeasured(box, 'chat box');
        await page.evaluate(async (text) => {
            // @ts-ignore
            await stTest.context().sendMessageAsUser(text);
        }, TEXT);
        const sent = page.locator('#chat .mes').last();
        await expect(sent.locator('.mes_text blockquote')).toBeVisible();
        const rendered = await looksIn(sent.locator('.mes_text .chat-text'));
        expect(rendered.map(look => look.tag)).toEqual(['BLOCKQUOTE', 'P', 'EM', 'Q', 'H1', 'P', 'EM', 'Q']);
        expect(typed).toEqual(rendered);
    });
});
