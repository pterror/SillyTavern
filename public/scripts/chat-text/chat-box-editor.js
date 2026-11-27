import {
    autocomplete as cmAutocomplete,
    commands as cmCommands,
    lookChanged,
    overtype,
    state as cmState,
    suggestions,
    textEditor,
    view as cmView,
} from '../../live-editor-lib.js';
import { boxSize } from './box-size.js';
import { caretInTextColor } from './caret.js';
import { displayedKeysOf } from './key-names.js';
import { BROWSER_TEXT_AIDS, commandKeys, renderedWith, editTools, editorKeymap, editorPage, findTool, formatTools, macroTool, pasteFor, visibleTools, toolbarFor } from './editor.js';
import { liveSearch } from './search.js';
import { macroCursorTooltip, macroPills, macroValueRequests, openableMacros } from './macros.js';
import { macroSuggestions, mentionSuggestions, slashSuggestions } from './suggest.js';
import { redrawEditor } from './surface.js';
import { escapePastPendingSuggestions } from './escape.js';
import { editorTooltips } from './tooltips.js';

const { EditorView, drawSelection, placeholder: placeholderText, keymap } = cmView;
const { history } = cmCommands;
const { Compartment } = cmState;
const { completionStatus } = cmAutocomplete;

/**
 * @typedef {import('@codemirror/view').EditorView} View
 */

/**
 * @typedef {object} ChatBoxEditorOptions
 * @property {Element} parent
 * @property {import('../chat-box-text.js').BoxText} text
 * @property {import('./surface.js').TextSetup} setup
 * @property {(source: string) => string | null | undefined} macroValue a macro's value, as the server sent it with the
 *   box's text: null when only known when sent, undefined when it sent none
 * @property {import('./macros.js').MacroValueRequester} [macroValues] where the value of a macro the text has none for is
 *   asked, when it is typed or pasted
 * @property {string} label what the field is, for assistive technology
 * @property {Parameters<typeof slashSuggestions>[0]} slashParser
 * @property {(text: string) => boolean} slashSuggestionsEnabled whether slash command suggestions show for the text as typed
 * @property {string} maxHeight how tall the box grows, a CSS length
 * @property {Element} [beside] shown beside the toolbar, in the room the bar keeps
 * @property {(text: string) => void} [changed] hears the text after each change, typed or written into it
 */

/**
 * @typedef {object} ChatBoxEditor
 * @property {View} view
 * @property {(text: string) => void} placeholder
 * @property {() => { text: string, changes: import('../chat-box-text.js').BoxChange[] }} unsaved the edits the text
 *   heard last doesn't include, as replacements in that text's positions with what each removes, and that text
 * @property {(base: string) => void} rebase keeps what the box shows, as edits over `base` in place of the text heard
 * @property {() => void} redraw draws the text again, as when its macros' values changed
 * @property {() => void} stop
 */

/**
 * The chat box: an editor over the box's text, drawn as messages are, with suggestions for slash commands, macros and
 * mentions, formatting on keys and its toolbar, overtype and pasted HTML as markdown, sized to its text
 * @param {ChatBoxEditorOptions} options
 * @returns {ChatBoxEditor}
 */
export function chatBoxEditor({ parent, text, setup, macroValue, macroValues, label, slashParser, slashSuggestionsEnabled, maxHeight, beside, changed = () => {} }) {
    const page = editorPage();
    /** @type {View} */
    let view;
    const opened = openableMacros(() => view, () => view.dispatch({ effects: lookChanged.of(undefined) }));
    let rawMacros = false;
    const pill = macroPills({ get: macroValue }, name => page.person(name, ''), page.t, () => rawMacros, opened.isOpen);
    const placeholders = new Compartment();
    const drawing = new Compartment();
    const editorHolder = document.createElement('div');
    editorHolder.className = 'chat-box-editor';
    parent.append(editorHolder);
    const made = textEditor({
        parent: editorHolder,
        text: text.port,
        edit: text.edited,
        extensions: [
            drawing.of(renderedWith(setup, pill)),
            EditorView.contentAttributes.of({ ...BROWSER_TEXT_AIDS, 'aria-multiline': 'true', 'aria-label': label }),
            history(),
            keymap.of(editorKeymap()),
            EditorView.lineWrapping,
            drawSelection(),
            caretInTextColor(),
            overtype(),
            liveSearch({ keysOf: displayedKeysOf }),
            pasteFor(setup),
            suggestions([slashSuggestions(slashParser, slashSuggestionsEnabled), macroSuggestions(macroValue, page.t), mentionSuggestions(name => page.person(name, ''))]),
            boxSize(maxHeight),
            editorTooltips(),
            macroCursorTooltip({ get: macroValue }, name => page.person(name, ''), page.t),
            opened.extension,
            ...(macroValues ? [macroValueRequests({ values: { get: macroValue }, requester: macroValues, redraw: () => view.dispatch({ effects: lookChanged.of(undefined) }) })] : []),
            escapePastPendingSuggestions(),
            placeholders.of([]),
            EditorView.updateListener.of((update) => {
                if (update.docChanged) changed(update.state.doc.toString());
            }),
        ],
    });
    view = made.view;
    redrawEditor(view.contentDOM, setup, next => view.dispatch({ effects: drawing.reconfigure(renderedWith(next, pill)) }));
    const toggleMacros = () => {
        rawMacros = !rawMacros;
        view.dispatch({ effects: lookChanged.of(undefined) });
        return true;
    };
    const byId = new Map([...formatTools(), macroTool(toggleMacros, () => rawMacros), findTool(), ...editTools()].map(tool => [tool.id, tool]));
    const stopKeys = commandKeys(view, byId);
    const bar = toolbarFor(view, visibleTools(byId));
    const row = document.createElement('div');
    row.className = 'chat-editor-bar';
    row.append(bar.element, ...(beside ? [beside] : []));
    parent.prepend(row);
    return {
        view,
        /** @returns {boolean} whether suggestions are shown, which take Enter and the arrows */
        suggesting: () => completionStatus(view.state) === 'active',
        unsaved() {
            const composed = made.unincluded();
            /** @type {import('../chat-box-text.js').BoxChange[]} */
            const changes = [];
            const { text: base } = composed;
            composed.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
                changes.push({ from, to, insert: inserted.toString(), deleted: base.slice(from, to) });
            });
            return { text: base, changes };
        },
        rebase(base) {
            text.rebased(base, made.rebase(base));
        },
        redraw() {
            view.dispatch({ effects: lookChanged.of(undefined) });
        },
        placeholder(hint) {
            view.dispatch({ effects: placeholders.reconfigure(hint ? placeholderText(hint) : []) });
        },
        stop() {
            stopKeys();
            bar.stop();
            made.stop();
            row.remove();
            editorHolder.remove();
        },
    };
}
