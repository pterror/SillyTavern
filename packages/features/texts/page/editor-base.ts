import { closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { defaultKeymap, deleteCharForward, historyKeymap, redo, selectAll, undo } from '@codemirror/commands';
import { Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap, tooltips } from '@codemirror/view';
import type { KeyBinding } from '@codemirror/view';

/** Browser text aids that CodeMirror turns off by default. */
export const BROWSER_TEXT_AIDS = { spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' };

/** Left to the page: accepting an edit, sending. */
const PAGE_KEYS = new Set(['Mod-Enter']);

const shiftDelete = (view: EditorView): boolean =>
    view.state.selection.ranges.every((range) => range.empty) && deleteCharForward(view);

/** CodeMirror's default keys, minus undo, redo and select all, which the page binds as commands. */
export const editorKeys = (): KeyBinding[] => [
    { key: 'Shift-Delete', run: shiftDelete },
    ...defaultKeymap.filter((binding) => !PAGE_KEYS.has(binding.key ?? '') && binding.run !== selectAll),
    ...historyKeymap.filter((binding) => binding.run !== undo && binding.run !== redo),
];

function selectedLines(view: EditorView) {
    const { doc, selection } = view.state;
    const first = doc.lineAt(selection.main.from).number;
    const last = doc.lineAt(selection.main.to).number;
    return Array.from({ length: last - first + 1 }, (_, at) => doc.line(first + at));
}

/**
 * Tab inserts a tab, or indents each selected line if the selection spans lines; Shift-Tab removes one leading tab per
 * line.
 */
export const tabKeys = (): Extension =>
    keymap.of([
        {
            key: 'Tab',
            run(view) {
                const lines = selectedLines(view);
                if (lines.length === 1) view.dispatch(view.state.replaceSelection('\t'), { userEvent: 'input' });
                else
                    view.dispatch({
                        changes: lines.map((line) => ({ from: line.from, insert: '\t' })),
                        userEvent: 'input',
                    });
                return true;
            },
        },
        {
            key: 'Shift-Tab',
            run(view) {
                const changes = selectedLines(view)
                    .filter((line) => line.text.startsWith('\t'))
                    .map((line) => ({ from: line.from, to: line.from + 1 }));
                if (changes.length > 0) view.dispatch({ changes, userEvent: 'delete' });
                return true;
            },
        },
    ]);

/**
 * Lets Escape through to the page while completions are pending but not shown. CodeMirror would otherwise consume it to
 * cancel the request, so Escape right after typing would appear to do nothing.
 */
export const escapePastPending = (): Extension =>
    Prec.highest(
        keymap.of([
            {
                key: 'Escape',
                run(view) {
                    if (completionStatus(view.state) === 'pending') closeCompletion(view);
                    return false;
                },
            },
        ]),
    );

/** The part of the window that no ancestor of `element` clips. */
function unclippedSpace(element: Element) {
    let space = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    for (let at = element.parentElement; at !== null && at !== document.body; at = at.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(at);
        const clipsX = overflowX !== 'visible';
        const clipsY = overflowY !== 'visible';
        if (!clipsX && !clipsY) continue;
        const box = at.getBoundingClientRect();
        space = {
            left: clipsX ? Math.max(space.left, box.left) : space.left,
            right: clipsX ? Math.min(space.right, box.right) : space.right,
            top: clipsY ? Math.max(space.top, box.top) : space.top,
            bottom: clipsY ? Math.min(space.bottom, box.bottom) : space.bottom,
        };
    }
    return space;
}

// Made once for all editors: each theme made is a stylesheet of its own, and a browser restyles the whole document
// for a new stylesheet, every message of a long chat for each edit begun.
const LOOK = EditorView.theme({
    '&': { maxHeight: 'var(--st-editor-max-height, 75dvh)' },
    '.cm-scroller': { overflow: 'auto' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'currentColor' },
    '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
        background: 'color-mix(in srgb, Highlight 55%, transparent)',
    },
});

/**
 * The editor grows with its text up to its greatest height, then scrolls; its caret and selection follow the theme
 * (CodeMirror's caret is black); its tooltips stay where nothing cuts them off.
 */
export const editorLook = (): Extension => [LOOK, tooltips({ tooltipSpace: (view) => unclippedSpace(view.dom) })];
