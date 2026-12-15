import {
    commands as cmCommands,
    grammarLanguage,
    keyHints,
    lookChanged,
    lookDecorations,
    markdownFormat,
    modifierHeld,
    overlays as drawnOverlays,
    overtype,
    search as cmSearch,
    state as cmState,
    suggestions,
    textEditor,
    toolbar,
    view as cmView,
    formatKey,
    isMac,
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

const { EditorView, drawSelection, placeholder: placeholderText, keymap } = cmView;
const { history, historyKeymap, defaultKeymap, deleteCharForward, undo, redo, selectAll } = cmCommands;
const { openSearchPanel, findNext, findPrevious, selectSelectionMatches, selectNextOccurrence, gotoLine } = cmSearch;
const { Compartment, StateField } = cmState;

/**
 * @typedef {import('@codemirror/view').EditorView} View
 * @typedef {import('@pterror/interact-editor/tool-buttons').Tool} Tool
 * @typedef {import('./surface.js').TextSetup} TextSetup
 */

/**
 * What editors read from the page
 * @typedef {object} EditorPage
 * @property {() => boolean} hotkeys whether the formatting keys are on (`enable_md_hotkeys`)
 * @property {() => readonly string[]} toolbarChoice the commands a person put on the toolbar, in order; none when they
 *   chose none, and the toolbar holds every formatting command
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

/** What a text box has of the browser's, which CodeMirror turns off: spelling checks, correction, capitals */
export const BROWSER_TEXT_AIDS = { spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' };

/** Find and replace, which an editor may not have */
const SEARCH_TOOLS = ['find'];

/** @type {ReturnType<typeof modifierHeld> | undefined} one for every editor, so an editor taken out with its message holds nothing on the window */
let shortcutsVisible;

/** Keys the page has for an editor (Mod+Enter accepts an edit or sends), which CodeMirror's own keys would take first */
const PAGE_KEYS = new Set(['Mod-Enter']);

/** CodeMirror's keys for the editor, less those the page binds as commands (undo, redo, select all) */
export const editorKeymap = () => [
    { key: 'Shift-Delete', run: shiftDelete },
    ...defaultKeymap.filter(binding => !PAGE_KEYS.has(binding.key ?? '') && binding.run !== selectAll),
    ...historyKeymap.filter(binding => binding.run !== undo && binding.run !== redo),
];

/** @type {import('@codemirror/view').Command} */
const shiftDelete = view => view.state.selection.ranges.every(range => range.empty) && deleteCharForward(view);

/**
 * Tab writes a tab character, or one at the start of each selected line; Shift+Tab takes one from each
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
 * An icon for a toolbar button
 * @param {string} name a Font Awesome icon
 * @returns {() => Element}
 */
const icon = name => () => {
    const made = document.createElement('i');
    made.className = `fa-solid ${name}`;
    made.setAttribute('aria-hidden', 'true');
    return made;
};

/**
 * Lets an image be chosen, uploads it, and writes it in where the cursor was, with its size so its space is kept
 * before it loads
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

/** @param {string} id @returns {string} the name of a tool the page has a key for */
const labelOf = id => FORMAT_KEYS.find(key => key.id === id)?.label(page.t) ?? id;

/**
 * The markdown formatting commands, and an image upload, as tools
 * @returns {Tool[]}
 */
export function formatTools() {
    const { toggleStyle, hasStyle } = markdownFormat;
    return [
        { id: 'bold', label: labelOf('bold'), icon: icon('fa-bold'), run: toggleStyle('bold'), on: state => hasStyle(state, 'bold') },
        { id: 'italic', label: labelOf('italic'), icon: icon('fa-italic'), run: toggleStyle('italic'), on: state => hasStyle(state, 'italic') },
        { id: 'underline', label: labelOf('underline'), icon: icon('fa-underline'), run: toggleStyle('underline'), on: state => hasStyle(state, 'underline') },
        { id: 'strike', label: labelOf('strike'), icon: icon('fa-strikethrough'), run: toggleStyle('strike'), on: state => hasStyle(state, 'strike') },
        { id: 'code', label: labelOf('code'), icon: icon('fa-code'), run: toggleStyle('code'), on: state => hasStyle(state, 'code') },
        { id: 'heading', label: page.t`Heading`, icon: icon('fa-heading'), run: markdownFormat.heading, on: markdownFormat.inHeading },
        { id: 'link', label: page.t`Link`, icon: icon('fa-link'), run: markdownFormat.link, on: markdownFormat.inLink },
        { id: 'quote', label: page.t`Quote`, icon: icon('fa-quote-left'), run: markdownFormat.quote, on: markdownFormat.inQuote },
        { id: 'list', label: page.t`List`, icon: icon('fa-list-ul'), run: markdownFormat.list, on: markdownFormat.inList },
        { id: 'codeBlock', label: page.t`Code block`, icon: icon('fa-terminal'), run: markdownFormat.codeBlock, on: markdownFormat.inCodeBlock },
        { id: 'image', label: page.t`Image`, icon: icon('fa-image'), run: insertImage },
    ];
}

/**
 * The tool that draws macros as written instead of their values
 * @param {import('@codemirror/view').Command} toggle
 * @param {() => boolean} on whether they are drawn as written
 * @returns {Tool}
 */
export function macroTool(toggle, on) {
    return { id: 'macros', label: labelOf('macros'), icon: icon('fa-file-code'), run: toggle, on };
}

/** @returns {Tool} the tool that opens find and replace */
export function findTool() {
    return { id: 'find', label: labelOfEditorKey('find'), icon: icon('fa-magnifying-glass'), run: openSearchPanel };
}

/** @param {string} id @returns {string} the name of an editor action the page has a key for */
const labelOfEditorKey = id => EDITOR_KEYS.find(key => key.id === id)?.label(page.t) ?? id;

/**
 * The editor's other actions (searching, selecting, how a paste is kept), as tools
 * @returns {Tool[]}
 */
export function editTools() {
    /** @type {(id: string, name: string, run: import('@codemirror/view').Command, applies?: (state: import('@codemirror/state').EditorState) => boolean) => Tool} */
    const tool = (id, name, run, applies) => ({ id, label: labelOfEditorKey(id), icon: icon(name), run, ...(applies ? { applies } : {}) });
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

/** @type {WeakMap<View, ReadonlyMap<string, Tool>>} each editor's tools, for the page's commands to run on it */
const toolsOf = new WeakMap();

/**
 * Lets the page's formatting commands run on an editor while it has focus
 * @param {View} view
 * @param {ReadonlyMap<string, Tool>} byId the editor's tools by id
 * @returns {() => void} takes the editor out again
 */
export function commandKeys(view, byId) {
    toolsOf.set(view, byId);
    return () => toolsOf.delete(view);
}

/** @returns {View | null} the editor that has focus */
function focusedEditor() {
    const at = document.activeElement?.closest('.cm-editor');
    return at instanceof HTMLElement ? EditorView.findFromDOM(at) : null;
}

/**
 * The tool of the editor that has focus, for the page's formatting command
 * @param {string} id the tool's id
 * @returns {Readonly<{ view: View, tool: Tool }> | null}
 */
export function focusedTool(id) {
    const view = focusedEditor();
    const tool = view ? toolsOf.get(view)?.get(id) : undefined;
    return view && tool ? { view, tool } : null;
}

/**
 * The tools an editor's toolbar shows: those the person chose, in their order, of the editor's own; when they chose
 * none, every formatting command and, where the editor has it, find and replace
 * @param {ReadonlyMap<string, Tool>} byId the editor's tools by id
 * @returns {import('@pterror/interact-editor/toolbar').Watched<readonly Tool[]>}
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
 * The toolbar of an editor, in the space it reserves, its buttons naming their keys
 * @param {View} view
 * @param {import('@pterror/interact-editor/toolbar').Watched<readonly Tool[]>} tools
 * @returns {{ element: HTMLElement, stop: () => void }}
 */
export function toolbarFor(view, tools) {
    shortcutsVisible ??= modifierHeld({ modifier: isMac ? 'Meta' : 'Control' });
    /** @param {string} id */
    const keyOf = id => {
        if (!newUiStarted()) return undefined;
        const binding = newUi().commands.all().find(command => command.id === commandIdOfTool(id))?.keys?.[0];
        return binding ? formatSteps(binding, step => formatKey(step)) : undefined;
    };
    const bar = toolbar({ view, tools });
    const stopHints = keyHints({ buttons: bar.buttons, keyOf, held: shortcutsVisible });
    bar.element.classList.add('chat-editor-toolbar');
    bar.element.setAttribute('aria-label', page.t`Formatting`);
    return {
        element: bar.element,
        stop() {
            stopHints();
            bar.stop();
        },
    };
}

/**
 * How an editor draws its text: its grammar, its look with macros as the given pieces, and the classes styling it
 * @param {TextSetup} setup
 * @param {(source: string, from: number) => import('@pterror/interact-editor/look').Piece | undefined} pill
 * @param {() => import('../text-authorship.js').AuthorshipLookup | undefined} [authorship] where the editor's text is a model's
 *   now
 * @returns {import('@codemirror/state').Extension}
 */
export function renderedWith(setup, pill, authorship = () => undefined) {
    return [
        grammarLanguage(grammarOf(setup.grammar)),
        lookDecorations(lookOf(setup, pill, authorship)),
        EditorView.contentAttributes.of({ class: textClasses(setup) }),
    ];
}

/**
 * Who wrote an editor's text, as its macros are drawn, in the editor's positions: what a model wrote until the first
 * edit, which makes the text the person's
 * @param {string} initial the text as stored
 * @param {import('../text-authorship.js').MacroAuthorship | null | undefined} authorship in its positions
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
 * How an editor takes a paste: as plain text, with the picker for keeping its formatting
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

/** @returns {EditorPage} what editors read from the page */
export const editorPage = () => page;

/**
 * The editor's text holds each line break as `\n`, as CodeMirror's document does: `\r\n` and `\r` in a text as stored are
 * one line break each there, so positions in the stored text and the editor's differ by a `\r\n`'s `\r` before them
 * @param {string} text
 * @returns {string}
 */
const editorText = text => text.replace(/\r\n?/g, '\n');

/**
 * @param {string} text a text as stored
 * @param {number} at a position in it
 * @returns {number} the position in the editor's text
 */
const editorPosition = (text, at) => at - (text.slice(0, at).match(/\r\n/g)?.length ?? 0);

/**
 * @typedef {object} ChatEditorOptions
 * @property {Element} parent where the editor and its toolbar go
 * @property {TextSetup} setup how the text is drawn
 * @property {(source: string) => string | null | undefined} macroValue a macro's value, as the text came with it
 * @property {import('./macros.js').MacroValueRequester} [macroValues] where the value of a macro the text has none for is
 *   asked, when it is typed or pasted; none leaves those macros without one
 * @property {string} speaker whose text it is, for mentions
 * @property {(macroName: string) => import('../macro-pill.js').MacroPerson | null} [person] who a mention names; by
 *   default the page's person for the speaker
 * @property {string} initial the text
 * @property {(text: string) => void} [edited] hears the text after each edit
 * @property {(text: string) => Promise<unknown>} [save] stores the text, answering when it is stored
 * @property {import('@pterror/interact-editor/text-editor').Text} [text] the text as kept elsewhere, which says the
 *   latest of the editor's edits it includes: the editor shows it with the edits it doesn't include laid over it, and
 *   `save` isn't used
 * @property {import('@pterror/interact-editor/text-editor').Edit} [edit] hears each edit, with the id `text` names it by
 * @property {boolean} [toolbar] whether the editor has its toolbar; it has by default
 * @property {readonly Tool[]} [tools] tools of its own, in place of the default tool of the same id (`undo`, `redo`)
 * @property {string} [className] classes of the element holding the editor and its toolbar
 * @property {string} [label] what the field is, for assistive technology
 * @property {string} [placeholder]
 * @property {() => import('./search.js').PresetContext} [presetContext]
 * @property {import('@codemirror/state').Extension} [extensions] more of the editor
 * @property {readonly import('@pterror/interact-editor/reader').Overlay[]} [overlays] drawn over the text, as a reader
 *   draws them
 */

/**
 * @typedef {object} ChatEditor
 * @property {View} view
 * @property {() => string} text the text as edited: as it opened until an edit, then with its line breaks as `\n`
 * @property {() => Promise<void>} save stores the text as edited now
 * @property {(from: number, to?: number) => void} place selects from one position in the text as it opened to another,
 *   and scrolls to it
 * @property {() => void} redraw draws the text again, as when its macros' values changed
 * @property {() => { text: string, changes: import('../chat-box-text.js').BoxChange[] }} unincluded the edits the text
 *   heard last doesn't include, as replacements in that text's positions with what each removes, and that text
 * @property {() => string | undefined} latest the id of the latest edit
 * @property {() => void} stop
 */

/**
 * An editor over chat text: the reader's grammar and look with macros as pills, markdown formatting from the keys and
 * the toolbar, find and replace with its presets, suggestions for mentions, and pasted
 * HTML as markdown. Each edit is handed on; `save` stores the text through the page's own save.
 * @param {ChatEditorOptions} options
 * @returns {ChatEditor}
 */
export function chatEditor({ parent, setup, macroValue, macroValues, speaker, person = name => page.person(name, speaker), initial, edited = () => {}, save = async () => {}, text: elsewhere, edit: onEdit = () => {}, toolbar: hasToolbar = true, tools: ownTools = [], className, label, placeholder, presetContext, extensions = [], overlays = [] }) {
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
    const redraw = () => view.dispatch({ effects: lookChanged.of(undefined) });
    const toggleMacros = () => {
        rawMacros = !rawMacros;
        redraw();
        return true;
    };
    /** @type {readonly Tool[]} */
    const tools = [
        ...formatTools(),
        macroTool(toggleMacros, () => rawMacros),
        findTool(),
        ...editTools(),
        { id: 'presets', label: page.t`Find and replace presets`, icon: icon('fa-wand-magic-sparkles'), run: v => (showPresets(v), true) },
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
            boxSize('75dvh'),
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
            extensions,
        ],
    });
    view = made.view;
    redrawEditor(view.contentDOM, setup, next => view.dispatch({ effects: drawing.reconfigure(renderedWith(next, pill, authorship)) }));

    // After the text, so opening the editor moves and covers nothing of what the person was pointing at.
    const bar = hasToolbar ? toolbarFor(view, visibleTools(byId)) : null;
    if (bar) holder.append(bar.element);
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
            const composed = made.unincluded();
            /** @type {import('../chat-box-text.js').BoxChange[]} */
            const changes = [];
            composed.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
                changes.push({ from, to, insert: inserted.toString(), deleted: composed.text.slice(from, to) });
            });
            return { text: composed.text, changes };
        },
        latest: () => latest,
        stop() {
            stopKeys();
            bar?.stop();
            made.stop();
            holder.remove();
        },
    };
}
