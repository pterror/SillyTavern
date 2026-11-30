import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.window = /** @type {any} */ (window);
globalThis.document = /** @type {any} */ (window.document);

jest.unstable_mockModule('../public/lib.js', async () => {
    const { default: createDOMPurify } = await import('dompurify');
    const { default: css } = await import('@adobe/css-tools');
    const { default: hljs } = await import('highlight.js');
    const { reader } = await import('@pterror/interact-editor/reader');
    const { GFM, parser: markdownParser } = await import('@lezer/markdown');
    const { NodeType, Parser, Tree, parseMixed } = await import('@lezer/common');
    const { parser: htmlParser } = await import('@lezer/html');
    const { definitionOf, gfmLook, htmlLook, markdownLook } = await import('@pterror/interact-markdown/look');
    return { DOMPurify: createDOMPurify(/** @type {any} */ (window)), css, hljs, reader, markdownParser, GFM, htmlParser, parseMixed, Parser, Tree, NodeType, markdownLook, gfmLook, htmlLook, definitionOf };
});

/** @type {typeof import('../public/scripts/chat-text/macros.js')} */
let macros;
/** @type {typeof import('@codemirror/state')} */
let cmState;
/** @type {typeof import('@codemirror/view')} */
let cmView;
/** @type {import('@lezer/common').Parser} */
let grammar;
/** @type {typeof import('@pterror/interact-editor/grammar-language')} */
let language;

beforeAll(async () => {
    macros = await import('../public/scripts/chat-text/macros.js');
    cmState = await import('@codemirror/state');
    cmView = await import('@codemirror/view');
    language = await import('@pterror/interact-editor/grammar-language');
    const { parser } = await import('@lezer/markdown');
    const { chatMarkdownExtensions } = await import('../public/scripts/chat-text/grammar.js');
    grammar = parser.configure(chatMarkdownExtensions());
});

const t = (/** @type {TemplateStringsArray} */ strings, /** @type {any[]} */ ...values) => String.raw({ raw: strings }, ...values);

/**
 * What the tooltip beside the cursor says with the cursor at `head` of `doc`, or null when it shows none
 * @param {string} doc
 * @param {number} head
 * @param {(source: string) => string | null | undefined} get
 * @param {{ focused?: boolean, anchor?: number, about?: (name: string) => string | undefined }} [options]
 */
function tooltipAt(doc, head, get, { focused = true, anchor = head, about = () => undefined } = {}) {
    const extension = macros.macroCursorTooltip({ get, about }, name => (name === 'user' ? { name: 'Sam', avatarUrl: '/a.png', about: '' } : null), t);
    let state = cmState.EditorState.create({
        doc,
        selection: { anchor, head },
        extensions: [language.grammarLanguage(grammar), extension],
    });
    if (focused) {
        const focusing = state.facet(cmView.EditorView.focusChangeEffect).map(change => change(state, true));
        state = state.update({ effects: focusing.filter(effect => effect !== null) }).state;
    }
    const tooltip = state.facet(cmView.showTooltip).find(Boolean);
    if (!tooltip) return null;
    return { above: tooltip.above, pos: tooltip.pos, text: tooltip.create(/** @type {any} */ ({ state })).dom.textContent };
}

describe('macro tooltip', () => {
    test('includes the name macros\' descriptions, values, notes and person cards', async () => {
        const { macroDescription } = await import('../public/scripts/macro-pill.js');
        expect(tooltipAt('{{char}}', 4, () => 'Ann')?.text).toBe('{{char}}The character\'s name.');
        expect(tooltipAt('{{user}}', 4, () => 'Sam', { about: name => (name === 'user' ? 'Sam is short.' : undefined) })?.text).toBe('Sam{{user}}Sam is short.Your current Persona username.');
        expect(tooltipAt('{{group}}', 4, () => '')?.text).toContain('Sends nothing');
        expect(tooltipAt('{{ Group }}', 4, () => undefined)?.text).toBe('{{ Group }}Comma-separated list of group member names (including muted) or the character name in solo chats.');
        expect(macroDescription('time')).toEqual([]);
    });

    test('describes the macro and its value at the cursor', () => {
        const values = (/** @type {string} */ source) => (source === '{{char}}' ? 'Ann' : undefined);
        const doc = 'Feeling {{char}} today';
        for (const head of [8, 12, 16]) {
            const tooltip = tooltipAt(doc, head, values);
            expect(tooltip?.text).toBe('{{char}}The character\'s name.');
            expect(tooltip?.above).toBe(true);
            expect(tooltip?.pos).toBe(head);
        }
    });

    test('shows nothing outside a name macro, in a selection or without focus', () => {
        const doc = 'Feeling {{char}} today {{getvar::mood}}';
        expect(tooltipAt(doc, 3, () => 'x')).toBeNull();
        expect(tooltipAt(doc, 20, () => 'x')).toBeNull();
        expect(tooltipAt(doc, 28, () => 'x')).toBeNull();
        expect(tooltipAt(doc, 12, () => 'x', { anchor: 10 })).toBeNull();
        expect(tooltipAt(doc, 12, () => 'x', { focused: false })).toBeNull();
    });

});
