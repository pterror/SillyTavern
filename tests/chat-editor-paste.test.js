import { describe, expect, test } from 'bun:test';
import { EditorState } from '@codemirror/state';
import { choiceFor, cyclePaste, firstMode, dismissPaste, pastePicker, setChoice, switchPaste } from '../public/scripts/chat-text/paste.js';

const t = (/** @type {TemplateStringsArray} */ strings, /** @type {any[]} */ ...values) => String.raw({ raw: strings }, ...values);

/**
 * EditorState with pastePicker, plus a view stub that applies dispatched specs
 * @param {string} doc
 */
function editor(doc) {
    const view = {
        state: EditorState.create({ doc, extensions: [pastePicker({ shows: m => m, clean: h => h, t })] }),
        /** @param {import('@codemirror/state').TransactionSpec} spec */
        dispatch(spec) {
            view.state = view.state.update(spec).state;
        },
    };
    return view;
}

const labels = { plain: 'Text only', markdown: 'Keep formatting', html: 'Keep as HTML' };
const texts = { plain: 'Hello bold', markdown: 'Hello **bold**', html: '<p>Hello <b>bold</b></p>' };

/**
 * Dispatches a markdown paste at the end of the doc with its picker choice, as the paste handler does
 * @param {ReturnType<typeof editor>} view
 */
function paste(view) {
    const from = view.state.doc.length;
    const choice = /** @type {NonNullable<ReturnType<typeof choiceFor>>} */ (choiceFor(texts, 'markdown', labels, 'Paste options'));
    view.dispatch({
        changes: { from, insert: texts.markdown },
        effects: setChoice.of({ ...choice, from, to: from + texts.markdown.length }),
        userEvent: 'input.paste',
    });
}

describe('pastePicker', () => {
    test('choiceFor: null when every format has the same text', () => {
        expect(choiceFor({ plain: 'a', markdown: 'a', html: 'a' }, 'markdown', {}, '')).toBeNull();
    });

    test('choiceFor: modes in cycle order, skipping empty formats', () => {
        expect(choiceFor({ plain: 'a', markdown: 'b' }, 'markdown', {}, '')?.modes).toEqual(['plain', 'markdown']);
        expect(choiceFor({ plain: '', markdown: 'b', html: 'c' }, 'markdown', {}, '')?.modes).toEqual(['markdown', 'html']);
    });

    test('firstMode: plain, else the first format with text', () => {
        expect(firstMode(texts)).toBe('plain');
        expect(firstMode({ plain: '', markdown: 'b', html: 'c' })).toBe('markdown');
    });

    test('cyclePaste, dismissPaste, switchPaste: return false without a pending paste', () => {
        const view = editor('x');
        expect(cyclePaste(view)).toBe(false);
        expect(dismissPaste(view)).toBe(false);
        expect(switchPaste(view, 'plain')).toBe(false);
    });

    test('switchPaste: replaces only the pasted range and puts the cursor at its end', () => {
        const view = editor('Before ');
        paste(view);
        expect(switchPaste(view, 'html')).toBe(true);
        expect(view.state.doc.toString()).toBe(`Before ${texts.html}`);
        expect(view.state.selection.main.head).toBe(view.state.doc.length);
        switchPaste(view, 'plain');
        expect(view.state.doc.toString()).toBe(`Before ${texts.plain}`);
    });

    test('cyclePaste: cycles plain, markdown, html and wraps around', () => {
        const view = editor('');
        paste(view);
        const seen = [];
        for (let i = 0; i < 4; i++) {
            cyclePaste(view);
            seen.push(view.state.doc.toString());
        }
        expect(seen).toEqual([texts.html, texts.plain, texts.markdown, texts.html]);
    });

    test('closes on dismissPaste or a later edit', () => {
        const view = editor('');
        paste(view);
        expect(dismissPaste(view)).toBe(true);
        expect(cyclePaste(view)).toBe(false);
        paste(view);
        view.dispatch({ changes: { from: 0, insert: 'x' } });
        expect(cyclePaste(view)).toBe(false);
    });
});
