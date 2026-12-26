import {
    autocomplete as cmAutocomplete,
    commands as cmCommands,
    grammarLanguage,
    rulesChanged,
    ruleDecorations,
    markdownFormat,
    overlays as drawnOverlays,
    overtype,
    search as cmSearch,
    state as cmState,
    suggestions,
    textEditor,
    view as cmView,
    formatKey,
    formatSteps,
} from '../../live-editor-lib.js';
import { DOMPurify } from '../../lib.js';
import { EDITOR_KEYS, FORMAT_KEYS, commandIdOfTool } from './format-keys.js';
import { ariaShortcut, displayedKeysOf } from './key-names.js';
import { newUi, newUiStarted } from '../new-ui-page.js';
import { boxSize } from './box-size.js';
import { caretInTextColor } from './caret.js';
import { macroCursorTooltip, macroPills, macroValueRequests, openableMacros } from './macros.js';
import { authorshipLookup } from '../text-authorship.js';
import { cyclePaste, hasPasteChoice, pastePicker } from './paste.js';
import { savedText } from './saved-text.js';
import { liveSearch, showPresets } from './search.js';
import { mentionSuggestions } from './suggest.js';
import { renderedText, grammarOf, lookOf, redrawEditor, textClasses } from './surface.js';
import { escapePastPendingSuggestions } from './escape.js';
import { editorTooltips } from './tooltips.js';
import { formatBar } from './format-bar.js';

const { EditorView, drawSelection, placeholder: placeholderText, keymap } = cmView;
const { completionStatus } = cmAutocomplete;
const { history, historyKeymap, defaultKeymap, deleteCharForward, undo, redo, selectAll } = cmCommands;
const { openSearchPanel, findNext, findPrevious, selectSelectionMatches, selectNextOccurrence, gotoLine } = cmSearch;
const { Compartment, StateField } = cmState;

/**
 * @typedef {import('@codemirror/view').EditorView} View
 * @typedef {import('@pterror/interact-text/tool-buttons').Tool} Tool
 * @typedef {import('./surface.js').TextSetup} TextSetup
 */

/**
 * @typedef {object} EditorPage
 * @property {() => boolean} hotkeys `enable_md_hotkeys`
 * @property {() => readonly string[]} toolbarChoice user's toolbar tool ids in order; empty means the default set
 * @property {(file: File) => Promise<string>} uploadImage
 * @property {(macroName: string, speaker: string) => import('../macro-pill.js').MacroPerson | null} person
 * @property {import('../macro-pill.js').Translate} t
 */

/** @type {EditorPage} */
let page;

/** @param {EditorPage} dependencies */
export function initChatEditors(dependencies) {
    page = dependencies;
}

/** Re-enables browser text aids that CodeMirror turns off by default */
export const BROWSER_TEXT_AIDS = { spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' };

/** Default toolbar tools that an editor may lack (`find: false`) */
const SEARCH_TOOLS = ['find'];

/** Removed from CodeMirror's keymap so the page gets them (Mod-Enter: accept edit / send) */
const PAGE_KEYS = new Set(['Mod-Enter']);

/** CodeMirror's default keys, minus undo, redo and select all, which the page binds as commands */
export const editorKeymap = () => [
    { key: 'Shift-Delete', run: shiftDelete },
    ...defaultKeymap.filter(binding => !PAGE_KEYS.has(binding.key ?? '') && binding.run !== selectAll),
    ...historyKeymap.filter(binding => binding.run !== undo && binding.run !== redo),
];

/** @type {import('@codemirror/view').Command} */
const shiftDelete = view => view.state.selection.ranges.every(range => range.empty) && deleteCharForward(view);

/**
 * Tab inserts a tab, or indents each selected line if the selection spans lines; Shift-Tab removes one leading tab
 * per line.
 * @returns {import('@codemirror/state').Extension}
 */
export function tabKeys() {
    /** @param {View} view */
    const lines = (view) => {
        const { from, to } = view.state.selection.main;
        const first = view.state.doc.lineAt(from).number;
        const last = view.state.doc.lineAt(to).number;
        return Array.from({ length: last - first + 1 }, (_, i) => view.state.doc.line(first + i));
    };
    return keymap.of([
        {
            key: 'Tab',
            run(view) {
                const { from, to } = view.state.selection.main;
                if (view.state.doc.lineAt(from).number === view.state.doc.lineAt(to).number) {
                    view.dispatch(view.state.replaceSelection('\t'), { userEvent: 'input' });
                } else {
                    view.dispatch({ changes: lines(view).map(line => ({ from: line.from, insert: '\t' })), userEvent: 'input' });
                }
                return true;
            },
        },
        {
            key: 'Shift-Tab',
            run(view) {
                const changes = lines(view).filter(line => line.text.startsWith('\t')).map(line => ({ from: line.from, to: line.from + 1 }));
                if (changes.length) view.dispatch({ changes, userEvent: 'delete' });
                return true;
            },
        },
    ]);
}

/**
 * @param {string} name Font Awesome icon class
 * @returns {() => Element}
 */
const icon = name => () => {
    const made = document.createElement('i');
    made.className = `fa-solid ${name}`;
    made.setAttribute('aria-hidden', 'true');
    return made;
};

/**
 * Picks and uploads an image, then inserts markdown for it at the cursor. The ` =WxH` size suffix lets the renderer
 * reserve space before the image loads.
 * @param {View} view
 * @returns {boolean}
 */
function insertImage(view) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (!file) return;
        const at = view.state.selection.main.head;
        try {
            const [url, size] = await Promise.all([page.uploadImage(file), imageSize(file)]);
            const sized = size ? ` =${size.width}x${size.height}` : '';
            const markdown = `![${file.name}](${url}${sized})`;
            const to = Math.min(at, view.state.doc.length);
            view.dispatch({ changes: { from: to, insert: markdown }, selection: { anchor: to + markdown.length }, userEvent: 'input.format' });
        } catch (error) {
            toastr.error(String(error?.message ?? error), page.t`The image could not be uploaded`);
        }
    });
    input.click();
    return true;
}

/**
 * @param {File} file
 * @returns {Promise<{ width: number, height: number } | null>}
 */
async function imageSize(file) {
    try {
        const bitmap = await createImageBitmap(file);
        const size = { width: bitmap.width, height: bitmap.height };
        bitmap.close();
        return size;
    } catch {
        return null;
    }
}

/** @param {string} id @returns {string} label from `FORMAT_KEYS` */
const labelOf = id => FORMAT_KEYS.find(key => key.id === id)?.label(page.t) ?? id;

/**
 * @returns {Tool[]} markdown formatting tools plus image upload
 */
export function formatTools() {
    const { toggleStyle, hasStyle } = markdownFormat;
    return [
        { id: 'bold', label: labelOf('bold'), icon: icon('fa-bold'), run: toggleStyle('bold'), isPressed: state => hasStyle(state, 'bold') },
        { id: 'italic', label: labelOf('italic'), icon: icon('fa-italic'), run: toggleStyle('italic'), isPressed: state => hasStyle(state, 'italic') },
        { id: 'underline', label: labelOf('underline'), icon: icon('fa-underline'), run: toggleStyle('underline'), isPressed: state => hasStyle(state, 'underline') },
        { id: 'strike', label: labelOf('strike'), icon: icon('fa-strikethrough'), run: toggleStyle('strike'), isPressed: state => hasStyle(state, 'strike') },
        { id: 'code', label: labelOf('code'), icon: icon('fa-code'), run: toggleStyle('code'), isPressed: state => hasStyle(state, 'code') },
        { id: 'heading', label: page.t`Heading`, icon: icon('fa-heading'), run: markdownFormat.heading, isPressed: markdownFormat.inHeading },
        { id: 'link', label: page.t`Link`, icon: icon('fa-link'), run: markdownFormat.link, isPressed: markdownFormat.inLink },
        { id: 'quote', label: page.t`Quote`, icon: icon('fa-quote-left'), run: markdownFormat.quote, isPressed: markdownFormat.inQuote },
        { id: 'list', label: page.t`List`, icon: icon('fa-list-ul'), run: markdownFormat.list, isPressed: markdownFormat.inList },
        { id: 'codeBlock', label: page.t`Code block`, icon: icon('fa-terminal'), run: markdownFormat.codeBlock, isPressed: markdownFormat.inCodeBlock },
        { id: 'image', label: page.t`Image`, icon: icon('fa-image'), run: insertImage },
    ];
}

/**
 * Toggles showing macros as raw source instead of their values.
 * @param {import('@codemirror/view').Command} toggle
 * @param {() => boolean} on true while raw source is shown
 * @returns {Tool}
 */
export function macroTool(toggle, on) {
    return { id: 'macros', label: labelOf('macros'), icon: icon('fa-file-code'), run: toggle, isPressed: on };
}

/** @returns {Tool} */
export function findTool() {
    return { id: 'find', label: labelOfEditorKey('find'), icon: icon('fa-magnifying-glass'), run: openSearchPanel };
}

/** @param {string} id @returns {string} label from `EDITOR_KEYS` */
const labelOfEditorKey = id => EDITOR_KEYS.find(key => key.id === id)?.label(page.t) ?? id;

/**
 * @returns {Tool[]} search, selection, history and paste mode tools
 */
export function editTools() {
    /** @type {(id: string, name: string, run: import('@codemirror/view').Command, isEnabled?: (state: import('@codemirror/state').EditorState) => boolean) => Tool} */
    const tool = (id, name, run, isEnabled) => ({ id, label: labelOfEditorKey(id), icon: icon(name), run, ...(isEnabled ? { isEnabled } : {}) });
    return [
        tool('findNext', 'fa-angle-down', findNext),
        tool('findPrevious', 'fa-angle-up', findPrevious),
        tool('selectMatches', 'fa-highlighter', selectSelectionMatches),
        tool('selectNextOccurrence', 'fa-i-cursor', selectNextOccurrence),
        tool('gotoLine', 'fa-hashtag', gotoLine),
        tool('undo', 'fa-rotate-left', undo),
        tool('redo', 'fa-rotate-right', redo),
        tool('selectAll', 'fa-object-group', selectAll),
        tool('pasteMode', 'fa-paste', cyclePaste, hasPasteChoice),
    ];
}

/** @type {WeakMap<View, ReadonlyMap<string, Tool>>} looked up by `focusedTool` */
const toolsOf = new WeakMap();

/**
 * Registers `view`'s tools so page commands can run them while it has focus.
 * @param {View} view
 * @param {ReadonlyMap<string, Tool>} byId
 * @returns {() => void} unregisters
 */
export function commandKeys(view, byId) {
    toolsOf.set(view, byId);
    return () => toolsOf.delete(view);
}

/** @returns {View | null} */
function focusedEditor() {
    const at = document.activeElement?.closest('.cm-editor');
    return at instanceof HTMLElement ? EditorView.findFromDOM(at) : null;
}

/** @returns {boolean} whether the focused editor shows completions; they take Enter and the arrow keys */
export function focusedSuggesting() {
    const view = focusedEditor();
    return view !== null && completionStatus(view.state) === 'active';
}

/**
 * @param {string} id tool id
 * @returns {Readonly<{ view: View, tool: Tool }> | null}
 */
export function focusedTool(id) {
    const view = focusedEditor();
    const tool = view ? toolsOf.get(view)?.get(id) : undefined;
    return view && tool ? { view, tool } : null;
}

/**
 * Toolbar tools: `page.toolbarChoice()` filtered to the editor's tools; if empty, all format tools plus find (when the
 * editor has it).
 * @param {ReadonlyMap<string, Tool>} byId
 * @returns {import('@pterror/interact-text/toolbar').Observable<readonly Tool[]>}
 */
export function visibleTools(byId) {
    return {
        get() {
            const chosen = page.toolbarChoice();
            const ids = chosen.length ? chosen : [...formatTools().map(tool => tool.id), ...SEARCH_TOOLS];
            return ids.map(id => byId.get(id)).filter(tool => tool !== undefined);
        },
        watch: () => () => {},
    };
}

/**
 * @param {string} id tool id
 * @returns {readonly string[] | undefined} display steps of the first key bound to the tool's page command
 */
function keyOf(id) {
    if (!newUiStarted()) return undefined;
    const binding = newUi().commands.all().find(command => command.id === commandIdOfTool(id))?.keys?.[0];
    return binding ? formatSteps(binding, step => formatKey(step)) : undefined;
}

/**
 * Format bar extension showing `visibleTools(byId)`.
 * @param {ReadonlyMap<string, Tool>} byId
 * @returns {import('@codemirror/state').Extension}
 */
export function formatBarOf(byId) {
    return formatBar({ tools: () => visibleTools(byId).get(), label: () => page.t`Formatting`, keyOf });
}

/**
 * Grammar, decorations (macros drawn via `pill`) and content classes for `setup`.
 * @param {TextSetup} setup
 * @param {(source: string, from: number) => import('@pterror/interact-text/rules').Widget | undefined} pill
 * @param {() => import('../text-authorship.js').AuthorshipLookup | undefined} [authorship] model-generated ranges
 * @returns {import('@codemirror/state').Extension}
 */
export function renderedWith(setup, pill, authorship = () => undefined) {
    return [
        grammarLanguage(grammarOf(setup.grammar)),
        ruleDecorations(lookOf(setup, pill, authorship)),
        EditorView.contentAttributes.of({ class: textClasses(setup) }),
    ];
}

/**
 * Tracks model-generated ranges (which affect macro drawing), converted to editor offsets. The first edit clears them:
 * an edited text counts as the user's.
 * @param {string} initial stored text, which may contain `\r\n`
 * @param {import('../text-authorship.js').MacroAuthorship | null | undefined} authorship offsets into `initial`
 */
function authorshipField(initial, authorship) {
    /** @type {import('../text-authorship.js').MacroAuthorship} */
    let current = {
        ...(authorship?.allLiteral ? { allLiteral: authorship.allLiteral } : {}),
        generated: (authorship?.generated ?? []).map(([from, to]) => [editorPosition(initial, from), editorPosition(initial, to)]),
    };
    const field = StateField.define({
        create: () => current,
        update(value, tr) {
            if (!tr.docChanged) return value;
            current = { ...(value.allLiteral ? { allLiteral: value.allLiteral } : {}), generated: [] };
            return current;
        },
    });
    return { extension: field, at: () => authorshipLookup(current) };
}

/**
 * Pastes as plain text, with a picker to keep the formatting instead.
 * @param {TextSetup} setup
 * @returns {import('@codemirror/state').Extension}
 */
export function pasteFor(setup) {
    return pastePicker({
        shows: markdown => renderedText(markdown, setup).textContent ?? '',
        clean: html => DOMPurify.sanitize(html, { WHOLE_DOCUMENT: false }),
        t: page.t,
        shortcut: () => ariaShortcut('editor.pasteMode'),
    });
}

/** @returns {EditorPage} */
export const editorPage = () => page;

/**
 * Normalizes line breaks to `\n`, as CodeMirror's document does. Offsets therefore differ from the stored text by one
 * per preceding `\r\n` (see `editorPosition`).
 * @param {string} text
 * @returns {string}
 */
const editorText = text => text.replace(/\r\n?/g, '\n');

/**
 * @param {string} text stored text
 * @param {number} at offset in `text`
 * @returns {number} offset in the editor's document
 */
const editorPosition = (text, at) => at - (text.slice(0, at).match(/\r\n/g)?.length ?? 0);

/**
 * @typedef {object} ChatEditorOptions
 * @property {Element} parent
 * @property {TextSetup} setup
 * @property {(source: string) => string | null | undefined} macroValue
 * @property {import('./macros.js').MacroValueRequester} [macroValues] requests values for macros typed or pasted
 *   without one; if omitted they stay unresolved
 * @property {string} speaker for mentions
 * @property {(macroName: string) => import('../macro-pill.js').MacroPerson | null} [person] defaults to
 *   `page.person(name, speaker)`
 * @property {string} initial
 * @property {(text: string) => void} [edited] called with the full text after each edit
 * @property {(text: string) => Promise<unknown>} [save] resolves once stored
 * @property {import('@pterror/interact-text/text-editor').Text} [text] external text source that reports which
 *   editor edit it includes; edits newer than that are rebased onto it. When given, `save` is not used.
 * @property {import('@pterror/interact-text/text-editor').Edit} [edit] called for each edit with its id
 * @property {boolean} [find] default true
 * @property {readonly Tool[]} [tools] override default tools with the same id (`undo`, `redo`)
 * @property {string} [className] added to the holder element
 * @property {string} [label] aria-label
 * @property {string} [placeholder]
 * @property {() => import('./search.js').PresetContext} [presetContext]
 * @property {import('@codemirror/state').Extension} [extensions]
 * @property {readonly import('@pterror/interact-text/viewer').Overlay[]} [overlays] same overlays the reader draws
 */

/** @typedef {{ from: number, to: number, insert: string, deleted: string }} BoxChange */

/**
 * @typedef {object} ChatEditor
 * @property {View} view
 * @property {() => string} text `initial` unchanged until the first edit; after that, with `\n` line breaks
 * @property {() => Promise<void>} save
 * @property {(from: number, to?: number) => void} place selects and scrolls to a range given in `initial` offsets
 * @property {() => void} redraw e.g. after macro values change
 * @property {() => { text: string, changes: BoxChange[] }} unincluded the last external
 *   text and the local changes not included in it, in that text's offsets
 * @property {() => string | undefined} latest id of the latest edit
 * @property {() => void} stop
 */

/**
 * Chat text editor: reader grammar and rendering with macro pills, markdown format keys and bar, find and replace
 * with presets, mention suggestions, HTML paste as markdown.
 * @param {ChatEditorOptions} options
 * @returns {ChatEditor}
 */
export function chatEditor({ parent, setup, macroValue, macroValues, speaker, person = name => page.person(name, speaker), initial, edited = () => {}, save = async () => {}, text: elsewhere, edit: onEdit = () => {}, find = true, tools: ownTools = [], className, label, placeholder, presetContext, extensions = [], overlays = [] }) {
    const asOpened = editorText(initial);
    let current = asOpened;
    let changed = false;
    /** @type {string | undefined} */
    let latest;
    let sent = 0;
    let rawMacros = false;
    const stored = savedText(asOpened);
    const opened = openableMacros(() => view, () => redraw());
    const kept = authorshipField(initial, setup.authorship);
    const authorship = kept.at;
    const valueSource = { get: macroValue, about: (/** @type {string} */ name) => macroValues?.about?.(name), people: (/** @type {string} */ name) => macroValues?.people?.(name) };
    const pill = macroPills(valueSource, person, page.t, () => rawMacros, opened.isOpen, authorship);
    const drawing = new Compartment();
    const holder = document.createElement('div');
    holder.className = className ? `chat-editor ${className}` : 'chat-editor';
    const editorHolder = document.createElement('div');
    holder.append(editorHolder);
    parent.append(holder);

    /** @type {View} */
    let view;
    const redraw = () => view.dispatch({ effects: rulesChanged.of(undefined) });
    const toggleMacros = () => {
        rawMacros = !rawMacros;
        redraw();
        return true;
    };
    /** @type {readonly Tool[]} */
    const tools = [
        ...formatTools(),
        macroTool(toggleMacros, () => rawMacros),
        ...(find ? [findTool()] : []),
        ...editTools(),
        ...(find ? [{ id: 'presets', label: page.t`Find and replace presets`, icon: icon('fa-wand-magic-sparkles'), run: (/** @type {View} */ v) => (showPresets(v), true) }] : []),
        ...ownTools,
    ];
    const byId = new Map(tools.map(tool => [tool.id, tool]));

    const made = textEditor({
        parent: editorHolder,
        text: elsewhere ?? stored.port,
        edit(changes, id) {
            for (const change of [...changes].reverse()) current = current.slice(0, change.from) + change.insert + current.slice(change.to);
            changed = true;
            latest = id;
            edited(current);
            onEdit(changes, id);
        },
        extensions: [
            kept.extension,
            drawing.of(renderedWith(setup, pill, authorship)),
            history(),
            keymap.of(editorKeymap()),
            EditorView.lineWrapping,
            boxSize('var(--st-editor-max-height, 75dvh)'),
            editorTooltips(),
            macroCursorTooltip(valueSource, person, page.t, authorship),
            opened.extension,
            ...(macroValues ? [macroValueRequests({ values: valueSource, requester: macroValues, redraw: () => redraw() })] : []),
            escapePastPendingSuggestions(),
            drawSelection(),
            caretInTextColor(),
            liveSearch({ context: presetContext ?? (() => ({ characterName: speaker })), keysOf: displayedKeysOf }),
            overtype(),
            pasteFor(setup),
            suggestions([mentionSuggestions(person)]),
            EditorView.contentAttributes.of({ ...BROWSER_TEXT_AIDS, 'aria-multiline': 'true', ...(label ? { 'aria-label': label } : {}) }),
            ...(placeholder ? [placeholderText(placeholder)] : []),
            drawnOverlays(overlays),
            formatBarOf(byId),
            extensions,
        ],
    });
    view = made.view;
    redrawEditor(view.contentDOM, setup, next => view.dispatch({ effects: drawing.reconfigure(renderedWith(next, pill, authorship)) }));

    const stopKeys = commandKeys(view, byId);

    return {
        view,
        text: () => (changed ? current : initial),
        async save() {
            const text = changed ? current : initial;
            const id = latest;
            sent += 1;
            const order = sent;
            await save(text);
            stored.saved(editorText(text), id, order);
        },
        place(from, to = from) {
            const at = (/** @type {number} */ position) => Math.min(editorPosition(initial, position), view.state.doc.length);
            view.dispatch({ selection: { anchor: at(from), head: at(to) }, scrollIntoView: true });
        },
        redraw,
        unincluded() {
            const composed = made.unconfirmed();
            /** @type {BoxChange[]} */
            const changes = [];
            composed.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
                changes.push({ from, to, insert: inserted.toString(), deleted: composed.text.slice(from, to) });
            });
            return { text: composed.text, changes };
        },
        latest: () => latest,
        stop() {
            stopKeys();
            made.stop();
            holder.remove();
        },
    };
}
