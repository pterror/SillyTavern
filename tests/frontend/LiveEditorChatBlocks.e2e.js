import { test, expect } from './fixtures.js';
import { editMessage, goToLine, messagesIn, seraphina, testSetup } from './frontent-test-utils.js';

const TEXT = [
    'First line',
    '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
    'After the blank lines :smile:',
    '',
    '# Heading',
    '',
    '> quoted *line*',
    '> second quoted',
    '',
    '> > nested',
    '',
    'Last line',
].join('\n');

/**
 * @param {import('@playwright/test').Page} page
 */
async function editedMessage(page) {
    await goToLine(page, [await seraphina(page)], [{ text: TEXT }]);
    const mes = messagesIn(page).last();
    await expect(mes.locator('.mes_text blockquote').first()).toBeVisible();
    const computedStylesOf = (/** @type {import('@playwright/test').Locator} */ blocks) => blocks.evaluateAll(els => els.map((el) => {
        const s = getComputedStyle(el);
        return {
            tag: el.tagName,
            borderLeft: `${s.borderLeftWidth} ${s.borderLeftStyle} ${s.borderLeftColor}`,
            paddingLeft: s.paddingLeft,
            background: s.backgroundColor,
            fontSize: s.fontSize,
            fontWeight: s.fontWeight,
        };
    }));
    const rendered = await computedStylesOf(mes.locator('.mes_text :is(blockquote, h1)'));
    expect(rendered.map(l => l.tag)).toEqual(['H1', 'BLOCKQUOTE', 'BLOCKQUOTE', 'BLOCKQUOTE']);
    await editMessage(mes);
    const edited = await computedStylesOf(mes.locator('.cm-content :is(blockquote, h1)'));
    return { mes, rendered, edited };
}

/** @param {import('@playwright/test').Locator} editor its `.cm-editor` */
function lineLayout(editor) {
    return editor.evaluate(async (dom) => {
        const lib = { view: await (await import('/ui/entry.js')).codemirrorView() };
        const view = /** @type {import('@codemirror/view').EditorView} */ (lib.view.EditorView.findFromDOM(/** @type {HTMLElement} */ (dom)));
        return [...dom.querySelectorAll('.cm-line')].map((line) => {
            const box = line.getBoundingClientRect();
            const block = view.lineBlockAt(view.posAtDOM(line));
            return { text: view.state.doc.lineAt(block.from).text, top: box.top, height: box.height, mapTop: view.documentTop + block.top, mapHeight: block.height };
        });
    });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function measureMessageEditor(page) {
    await testSetup.awaitST({ page });
    const { mes, rendered, edited } = await editedMessage(page);
    const nested = await mes.locator('.cm-content blockquote > blockquote .cm-line').allTextContents();
    const editor = mes.locator('.cm-editor');
    await mes.locator('.cm-line').last().scrollIntoViewIfNeeded();
    const lines = await lineLayout(editor);
    const target = lines.findIndex(l => l.text === '> quoted *line*');
    const targetBox = /** @type {{ x: number }} */ (await mes.locator('.cm-line').nth(target).boundingBox());
    await page.mouse.click(targetBox.x + 20, lines[target].top + lines[target].height / 2);
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    const selection = await editor.evaluate(async (dom) => {
        const lib = { view: await (await import('/ui/entry.js')).codemirrorView() };
        const view = /** @type {import('@codemirror/view').EditorView} */ (lib.view.EditorView.findFromDOM(/** @type {HTMLElement} */ (dom)));
        const { from, to } = view.state.selection.main;
        return view.state.sliceDoc(from, to);
    });
    return { rendered, edited, nested, lines, selection };
}

test('live editor: .cm-content headings and blockquotes match .mes_text in Chromium and Firefox', async ({ page, playwright, baseURL }) => {
    const firefox = await playwright.firefox.launch();
    try {
        const firefoxPage = await (await firefox.newContext({ baseURL })).newPage();
        for (const [browser, browserPage] of /** @type {const} */ ([['Chromium', page], ['Firefox', firefoxPage]])) {
            const { rendered, edited, nested, lines, selection } = await measureMessageEditor(browserPage);
            expect.soft(edited, `${browser}: editor h1/blockquote styles match .mes_text`).toEqual(rendered);
            expect.soft(nested, `${browser}: "> >" renders as a nested blockquote`).toEqual(['> > nested']);
            expect(lines.map(l => l.text), `${browser}: every line has a .cm-line`).toEqual(TEXT.split('\n'));
            const lineHeight = lines[0].height;
            expect(lineHeight).toBeGreaterThan(10);
            // CodeMirror leaves out the content's border.
            const border = lines[0].top - lines[0].mapTop;
            for (const line of lines) {
                expect.soft(Math.abs(line.top - line.mapTop - border),`${browser}: "${line.text}" top matches lineBlockAt`).toBeLessThan(1);
                expect.soft(Math.abs(line.height - line.mapHeight), `${browser}: "${line.text}" height matches lineBlockAt`).toBeLessThan(1);
            }
            for (const blank of lines.filter(l => l.text === '')) {
                expect.soft(Math.abs(blank.height - lineHeight), `${browser}: blank line height equals line height`).toBeLessThan(1);
            }
            expect.soft(selection, `${browser}: click, End, Shift+Home selects the line`).toBe('> quoted *line*');
        }
    } finally {
        await firefox.close();
    }
});
