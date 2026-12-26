import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, showTooltip } from '@codemirror/view';
import { rulesChanged } from '@pterror/interact-text/decorations';
import type { Widget } from '@pterror/interact-text/rules';
import { sameValue } from '@st/protocol/voice';
import { nameMacroOf } from './names.ts';
import type { NameMacro, Named } from './names.ts';
import type { Pills } from './pills.ts';

/** What an editor's names stand for now. */
export type NamesInText = {
    readonly named: (name: NameMacro) => Named | undefined;
    /** Whether the names in a range are left as written: a model wrote them. */
    readonly isLiteral: (from: number, to: number) => boolean;
};

type MacroWidget = Widget & { readonly source: string; readonly named: Named | undefined };

const isMacroWidget = (widget: Widget): widget is MacroWidget => 'source' in widget;

/** A macro in an editor: one token that shows what it stands for, and isn't drawn again while that stays the same. */
export function macroWidget(pills: Pills, name: NameMacro, source: string, named: Named | undefined): Widget {
    const widget: MacroWidget = {
        source,
        named,
        eq: (other) => isMacroWidget(other) && other.source === source && sameValue(other.named, named),
        toDOM: () => pills.pill({ name, source, named }, { isShort: true }),
    };
    return widget;
}

/** The macro touching `pos` on either side. */
function macroAt(state: EditorState, pos: number): { from: number; to: number } | null {
    const tree = syntaxTree(state);
    for (const side of [-1, 1] as const)
        for (let node = tree.resolveInner(pos, side); node.parent !== null; node = node.parent)
            if (node.name === 'Macro') return { from: node.from, to: node.to };
    return null;
}

const macroAtCursor = (state: EditorState) => {
    const { empty, head } = state.selection.main;
    return empty ? macroAt(state, head) : null;
};

const focused = StateEffect.define<boolean>();

/**
 * Tells of the macro at the cursor of the focused editor. Above the cursor, so it doesn't collide with suggestions; not
 * for what a model wrote.
 */
export function cursorTooltip(pills: Pills, { named, isLiteral }: NamesInText): Extension {
    const hasFocus = StateField.define({
        create: () => false,
        update: (value, tr) => tr.effects.reduce((now, effect) => (effect.is(focused) ? effect.value : now), value),
    });
    const create = (view: EditorView) => {
        const dom = document.createElement('div');
        dom.className = 'macro-tooltip macro-cursor-tooltip';
        let told: { source: string; named: Named | undefined } | null = null;
        const draw = (state: EditorState) => {
            const macro = macroAtCursor(state);
            if (macro === null) return;
            const source = state.sliceDoc(macro.from, macro.to);
            const name = nameMacroOf(source);
            if (name === null) return;
            const now = { source, named: named(name) };
            if (sameValue(told, now)) return;
            told = now;
            pills.describe(dom, { name, ...now });
        };
        draw(view.state);
        return {
            dom,
            update(update: { state: EditorState }) {
                draw(update.state);
            },
        };
    };
    return [
        hasFocus,
        EditorView.focusChangeEffect.of((_state, focusing) => focused.of(focusing)),
        showTooltip.compute([hasFocus, 'selection', 'doc'], (state) => {
            const macro = state.field(hasFocus) ? macroAtCursor(state) : null;
            if (macro === null || isLiteral(macro.from, macro.to)) return null;
            return { pos: state.selection.main.head, above: true, strictSide: false, arrow: false, create };
        }),
    ];
}

const openSource = StateEffect.define<{ from: number; to: number }>();

/** The macro whose source is shown for editing, until the cursor leaves it. */
const openedMacro = StateField.define<{ from: number; to: number } | null>({
    create: () => null,
    update(opened, tr) {
        for (const effect of tr.effects) if (effect.is(openSource)) return effect.value;
        if (opened === null) return null;
        const from = tr.changes.mapPos(opened.from, -1);
        const to = tr.changes.mapPos(opened.to, 1);
        const { head } = tr.newSelection.main;
        return head < from || head > to ? null : { from, to };
    },
});

export const isMacroOpen = (state: EditorState, from: number): boolean =>
    state.field(openedMacro, false)?.from === from;

/** A double click on a pill shows its source. */
export const openableMacros = (): Extension => [
    openedMacro,
    ViewPlugin.define((view) => {
        let isGone = false;
        return {
            update({ startState, state }) {
                if (startState.field(openedMacro) === null || state.field(openedMacro) !== null) return;
                queueMicrotask(() => {
                    if (!isGone) view.dispatch({ effects: rulesChanged.of(undefined) });
                });
            },
            destroy() {
                isGone = true;
            },
        };
    }),
    EditorView.domEventHandlers({
        dblclick(event, view) {
            const pill = event.target instanceof Element ? event.target.closest('.macro-pill') : null;
            const macro = pill === null ? null : macroAt(view.state, view.posAtDOM(pill));
            if (macro === null) return false;
            view.dispatch({
                effects: [openSource.of(macro), rulesChanged.of(undefined)],
                selection: { anchor: macro.to - 2 },
            });
            event.preventDefault();
            return true;
        },
    }),
];
