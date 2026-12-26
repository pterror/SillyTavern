import { EditorState } from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, showTooltip } from '@codemirror/view';
import { grammarLanguage } from '@pterror/interact-text/grammar-language';
import type { Tool } from '@pterror/interact-text/tool-buttons';
import { text, textString as t } from '@st/protocol/text';
import { afterEach, describe, expect, test } from 'vite-plus/test';
import { parserFor } from '../drawing.ts';
import { tabKeys } from '../editor-base.ts';
import { floatingPlace } from '../format-bar.ts';
import { cursorTooltip } from '../macros.ts';
import type { NamesInText } from '../macros.ts';
import type { NameMacro, Named } from '../names.ts';
import { pasted, pastes } from '../paste.ts';
import { createPills } from '../pills.ts';
import { mentions } from '../suggest.ts';
import { barTools } from '../tools.ts';

const views: EditorView[] = [];
afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
});
function viewOf(options: ConstructorParameters<typeof EditorView>[0]): EditorView {
    const view = new EditorView({ parent: document.body, ...options });
    views.push(view);
    return view;
}

const named = (value: string): Named => ({
    value,
    people: [{ name: value, about: '', picture: null }],
    isGroup: false,
});

describe('a paste', () => {
    const labels = { plain: text`Text only`, markdown: text`Keep formatting`, html: text`Keep as HTML` };
    const texts = { plain: 'Hello bold', markdown: 'Hello **bold**', html: '<p>Hello <b>bold</b></p>' };

    test('puts in the plain text, or the first way that has any', () => {
        expect(pasted(texts, labels)).toMatchObject({ insert: 'Hello bold', choice: { mode: 'plain' } });
        expect(pasted({ ...texts, plain: '' }, labels)).toMatchObject({
            insert: 'Hello **bold**',
            choice: { modes: ['markdown', 'html'] },
        });
    });

    test('leaves no choice where every way puts in the same', () => {
        expect(pasted({ plain: 'a', markdown: 'a', html: 'a' }, labels).choice).toBeNull();
    });

    const ADDRESS = 'https://x.y/a_(b)';
    function pasting() {
        const paste = pastes({ shows: (markdown) => markdown, keys: () => undefined, t });
        const doc = 'Read this now';
        const view = viewOf({ doc, selection: { anchor: 5, head: 9 }, extensions: [paste.extension] });
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', ADDRESS);
        view.contentDOM.dispatchEvent(
            Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData }),
        );
        return { paste, view, read: () => view.state.doc.toString() };
    }

    test('of an address over a selection can be kept as a link, in turns, only where it was', () => {
        const { paste, view, read } = pasting();
        expect(read()).toBe(`Read ${ADDRESS} now`);
        expect(paste.cycle(view)).toBe(true);
        expect(read()).toBe('Read [this](https://x.y/a_%28b%29) now');
        expect(view.state.selection.main.head).toBe(read().length - ' now'.length);
        paste.cycle(view);
        expect(read()).toBe(`Read ${ADDRESS} now`);
    });

    test('is settled by the next change', () => {
        const { paste, view, read } = pasting();
        view.dispatch({ changes: { from: 0, insert: 'x' } });
        expect(paste.hasChoice(view.state)).toBe(false);
        expect(paste.cycle(view)).toBe(false);
        expect(read()).toBe(`xRead ${ADDRESS} now`);
    });

    test('shows its ways in a menu', () => {
        const { view, read } = pasting();
        view.dom.querySelector<HTMLElement>('.paste-picker-toggle')?.click();
        const items = [...view.dom.querySelectorAll<HTMLElement>('.paste-picker-item')];
        expect(items.map((item) => [item.textContent, item.ariaChecked])).toEqual([
            ['Text only', 'true'],
            ['As link', 'false'],
        ]);
        items[1]?.click();
        expect(read()).toBe('Read [this](https://x.y/a_%28b%29) now');
    });
});

describe('mentions', () => {
    const suggest = mentions((name) => (name === 'char' ? named('Seraphina') : undefined));
    const after = (doc: string) => suggest((from, to) => doc.slice(from, to), doc.length, false);

    test('offer the names after an @ that starts a word', async () => {
        const offered = await after('hi @se');
        expect(offered?.from).toBe(4);
        expect(offered?.options.map(({ label, detail }) => [label, detail])).toEqual([
            ['user', '{{user}}'],
            ['Seraphina', '{{char}}'],
        ]);
        expect(await after('mail@x')).toBeUndefined();
        expect(await after('plain')).toBeUndefined();
    });

    test('put in the macro for the @ and what was typed', async () => {
        const option = (await after('hi @us'))!.options[0]!;
        const view = viewOf({ doc: 'hi @us' });
        (option.apply as (view: EditorView, from: number, to: number) => void)(view, 4, 6);
        expect(view.state.doc.toString()).toBe('hi {{user}}');
    });
});

describe('the tooltip at the cursor', () => {
    const pills = createPills({ t, pictureOf: ({ url }) => url, about: (source) => document.createElement(source) });
    const names: Partial<Record<NameMacro, Named>> = { char: named('Ann') };
    const doc = 'Feeling {{char}} today {{getvar::mood}}';

    function tooltipAt(
        head: number,
        {
            anchor = head,
            focused = true,
            isLiteral = () => false,
        }: { anchor?: number; focused?: boolean } & Partial<NamesInText> = {},
    ) {
        const extension = cursorTooltip(pills, { named: (name) => names[name], isLiteral } as NamesInText);
        let state = EditorState.create({
            doc,
            selection: { anchor, head },
            extensions: [grammarLanguage(parserFor({})), extension],
        });
        const focusing = state.facet(EditorView.focusChangeEffect).map((change) => change(state, focused));
        state = state.update({ effects: focusing.filter((effect) => effect !== null) }).state;
        const tooltip = state.facet(showTooltip).find((each) => each !== null);
        return tooltip && { ...tooltip, text: tooltip.create({ state } as EditorView).dom.textContent };
    }

    test('tells of a name anywhere in it, above', () => {
        for (const head of [8, 12, 16])
            expect(tooltipAt(head)).toMatchObject({ above: true, pos: head, text: "Ann{{char}}The character's name." });
    });

    test('is only for names, of the user’s own, without a selection, in the focused editor', () => {
        for (const head of [3, 20, 28]) expect(tooltipAt(head)).toBeUndefined();
        expect(tooltipAt(12, { anchor: 10 })).toBeUndefined();
        expect(tooltipAt(12, { focused: false })).toBeUndefined();
        expect(tooltipAt(12, { isLiteral: () => true })).toBeUndefined();
    });
});

describe('the bar', () => {
    const ids = [
        'bold',
        'italic',
        'underline',
        'strike',
        'code',
        'heading',
        'link',
        'quote',
        'list',
        'codeBlock',
        'image',
    ];
    const tools = (more: string[] = []) => new Map([...ids, ...more].map((id) => [id, { id } as unknown as Tool]));
    const shown = (chosen: unknown, more?: string[]) => barTools(chosen, tools(more)).map((tool) => tool.id);

    test('has the user’s tools in their order, of those there are, or else its own', () => {
        expect(shown([])).toEqual(ids);
        expect(shown(undefined)).toEqual(ids);
        expect(shown(['presets', 'bold', 'nothing'], ['presets'])).toEqual(['presets', 'bold']);
    });

    const area = { top: 0, left: 0, right: 1000, bottom: 800 };
    const at = (left: number, top: number, right = left) => ({ left, right, top, bottom: top + 20 });
    const bar = { width: 100, height: 30, area };
    test.each([
        ['above the selection, centered', { start: at(400, 300), end: at(600, 300), ...bar }, { left: 450, top: 262 }],
        ['below without room above', { start: at(400, 20), end: at(600, 60), ...bar }, { left: 450, top: 88 }],
        ['centered over lines', { start: at(500, 300), end: at(100, 340), ...bar }, { left: 250, top: 262 }],
        ['off the left edge', { start: at(0, 300), end: at(10, 300), ...bar }, { left: 8, top: 262 }],
        ['off the right edge', { start: at(990, 300), end: at(1000, 300), ...bar }, { left: 892, top: 262 }],
        [
            'over a keyboard',
            { start: at(400, 10), end: at(600, 500), ...bar, area: { ...area, bottom: 400 } },
            { left: 450, top: 362 },
        ],
    ])('goes %s', (_where, given, expected) => {
        expect(floatingPlace(given)).toEqual(expected);
    });
});

describe('Tab', () => {
    function pressed(doc: string, anchor: number, head: number, key: string) {
        let state = EditorState.create({ doc, selection: { anchor, head }, extensions: [tabKeys()] });
        const view = {
            get state() {
                return state;
            },
            dispatch(...specs: TransactionSpec[]) {
                state = state.update(...specs).state;
            },
        };
        const binding = state
            .facet(keymap)
            .flat()
            .find((each) => each.key === key);
        binding?.run?.(view as unknown as EditorView);
        return state.doc.toString();
    }

    test('puts in a tab, or indents the lines selected; Shift+Tab takes one from each', () => {
        expect(pressed('ab', 1, 1, 'Tab')).toBe('a\tb');
        expect(pressed('a\nb\nc', 0, 3, 'Tab')).toBe('\ta\n\tb\nc');
        expect(pressed('\ta\n\tb\nc', 0, 5, 'Shift-Tab')).toBe('a\nb\nc');
    });
});
