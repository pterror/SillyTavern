/**
 * @typedef {import('@pterror/interact-editor/suggestions').Suggest} Suggest
 * @typedef {import('@pterror/interact-editor/suggestions').Option} Option
 * @typedef {import('@codemirror/view').EditorView} EditorView
 */

/**
 * Replaces a range with text and puts the cursor after it
 * @param {EditorView} view
 * @param {number} from
 * @param {number} to
 * @param {string} insert
 */
function put(view, from, to, insert) {
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' });
}

const MENTIONABLE = ['user', 'char'];
const MENTION_BEFORE = /(?:^|[\s(["'*_])@[^\s@]*$/u;
const LINE_BEFORE = 200;

/**
 * People after `@`, written as the macro that names them
 * @param {(macroName: string) => import('../macro-pill.js').MacroPerson | null} person
 * @returns {Suggest}
 */
export function mentionSuggestions(person) {
    return (read, pos) => {
        const before = read(Math.max(0, pos - LINE_BEFORE), pos);
        const typed = MENTION_BEFORE.exec(before);
        if (!typed) return undefined;
        const at = pos - before.length + before.lastIndexOf('@');
        return {
            from: at + 1,
            to: pos,
            options: MENTIONABLE.map(macro => ({
                label: person(macro)?.name || macro,
                detail: `{{${macro}}}`,
                apply: (/** @type {EditorView} */ view, /** @type {number} */ _from, /** @type {number} */ to) => put(view, at, to, `{{${macro}}}`),
            })),
        };
    };
}
