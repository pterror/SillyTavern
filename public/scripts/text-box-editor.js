import { drawerStackChanged } from './drawer-stack.js';
import { handleLightboxImage } from './image-lightbox.js';
import { MacroValues, fetchMacroValues } from './macro-values.js';
import { attachActions, onceStarted, newUi } from './new-ui-page.js';
import { cardTextSetup, ownStyleScope } from './message-text.js';
import { loadChatEditor } from './chat-text/editors.js';
import { editPosition, showText, stopText } from './chat-text/surface.js';
import { withFilledAbout } from './macro-pill.js';
import { nameMacrosIn, withNameValues } from './name-macros.js';
import { textCount } from './text-count.js';

/**
 * Prompt text boxes (persona description, author's note, prompts, story string, overrides) shown as card fields are: the
 * text drawn by the reader, edited in the shared editor when the person starts an edit. Solid owns the values,
 * edit state, controls and widget lifetimes. The textarea is a compatibility boundary for existing settings code:
 * writes publish values and reads use the current surface value; editor changes mirror back as input events.
 */

/**
 * @typedef {object} TextBoxDeps
 * @property {() => import('./macro-values.js').MacroScope} macroScope
 * @property {(macroName: string) => import('./macro-pill.js').MacroPerson | null} macroPerson
 * @property {import('./macro-pill.js').Translate} t
 * @property {(text: string) => Promise<{ count: number, tokenizer: unknown, key: string | null }>} countTokens the server's count of a text no
 *   request saves; never rejects
 */

/** How long typing pauses before a text no request saves is counted, in milliseconds */
const DRAFT_COUNT_AFTER_MS = 400;

/** @type {TextBoxDeps} */
let deps;

/** @param {TextBoxDeps} dependencies */
export function initTextBoxes(dependencies) {
    deps = dependencies;
    textBoxesIn(document);
}

const valueProperty = /** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value'));

/** @type {WeakSet<HTMLTextAreaElement>} */
const made = new WeakSet();
const surfaces = new WeakMap();

/**
 * Makes a text box of each textarea under a root that says it is one, by `data-text-box`: `notes` for text drawn as a
 * card's description is, `literal` for text drawn as written
 * @param {ParentNode} root
 */
function textBoxesIn(root) {
    const stops = [];
    for (const textarea of root.querySelectorAll('textarea[data-text-box]')) {
        if (textarea instanceof HTMLTextAreaElement) {
            const stop = textBox(textarea);
            if (stop) stops.push(stop);
        }
    }
    return () => { for (const stop of stops.splice(0)) stop(); };
}

/**
 * @param {HTMLTextAreaElement} textarea
 * @returns {(() => void) | undefined}
 */
export function textBox(textarea) {
    if (made.has(textarea) || !deps) return;
    made.add(textarea);
    const kind = textarea.dataset['textBox'] === 'notes' ? 'notes' : 'literal';
    let pending = String(valueProperty.get?.call(textarea) ?? '');
    let disposed = false;
    let surface = null;
    const host = document.createElement('div');
    host.className = 'text_box';
    textarea.after(host);
    textarea.classList.add('text_box_source');
    const show = text => {
        pending = String(text ?? '');
        valueProperty.set?.call(textarea, pending);
        surface?.show(pending);
    };
    const ingest = () => show(valueProperty.get?.call(textarea));
    Object.defineProperty(textarea, 'value', {
        configurable: true,
        get: () => surface?.text() ?? pending,
        set: show,
    });
    textarea.addEventListener('input', ingest);
    const detach = onceStarted(ui => {
        surface = ui.textBox(host, pending, textarea.placeholder, {
            ...promptTextPorts({ kind, placeholder: textarea.placeholder }),
            changed(text) {
                pending = text;
                valueProperty.set?.call(textarea, text);
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
            },

        });
        surfaces.set(textarea, surface);
        return () => { surfaces.delete(textarea); surface?.dispose(); surface = null; };
    });
    return () => {
        if (disposed) return;
        disposed = true;
        pending = surface?.text() ?? pending;
        detach();
        textarea.removeEventListener('input', ingest);
        Reflect.deleteProperty(textarea, 'value');
        valueProperty.set?.call(textarea, pending);
        host.remove();
        textarea.classList.remove('text_box_source');
        made.delete(textarea);
    };
}

/**
 * Widget ports shared by composed prompt and override surfaces; they never discover values through DOM.
 * @param {{kind?: 'notes'|'literal', placeholder?: string, scope?: () => import('./macro-values.js').MacroScope, tab?: boolean, editorClass?: string, label?: string, overlays?: readonly import('@pterror/interact-editor/reader').Overlay[]}} [options]
 *   `scope`: the scope the text's macros are filled in from as it is now; the open chat's by default. `overlays`: drawn
 *   over the text, read or edited
 * @returns {Parameters<import('/ui/entry.js').NewUi['textBox']>[3]}
 */
export function promptTextPorts({ kind = 'literal', placeholder = '', scope = () => deps.macroScope(), tab = false, editorClass = 'text_box_editor macro_preview_content mes_text', label, overlays = [] } = {}) {
    /** @type {(setup: import('./chat-text/surface.js').TextSetup) => import('./chat-text/surface.js').TextSetup} */
    const withOverlays = setup => {
        const now = setup.now;
        return { ...setup, overlays: () => [...overlays], ...(now ? { now: () => withOverlays(now()) } : {}) };
    };
    return {
        changed() {},
        count: (host, { draft = false } = {}) => textCount(host, { t: deps.t, ...(draft ? { draft: { count: deps.countTokens, after: DRAFT_COUNT_AFTER_MS } } : {}) }),
        editAt: (event, element) => editPosition(event, element),
        image: handleLightboxImage,
        reader(element) {
            const values = new MacroValues(scope);
            const styles = ownStyleScope();
            let round = 0, stopped = false;
            return {
                show(text) {
                    const current = ++round;
                    element.textContent = text;
                    void values.requestMacrosIn(text).then(() => {
                        if (!stopped && current === round) showText(element, text, withOverlays(cardTextSetup(kind, {
                            values, person: name => deps.macroPerson(name), scope: styles,
                        })));
                    });
                },
                stop() { stopped = true; round++; stopText(element); },
            };
        },
        editor(element, text, at, changed, done) {
            const values = new MacroValues(scope);
            const styles = ownStyleScope();
            let stopped = false, desired = text, editor = null, detachActions = null;
            void values.requestMacrosIn(text);
            void loadChatEditor().then(({ chatEditor, tabKeys }) => {
                if (stopped) return;
                editor = chatEditor({
                    parent: element,
                    setup: cardTextSetup(kind, { values, person: name => deps.macroPerson(name), scope: styles }),
                    macroValue: values.valueOf, macroValues: values, speaker: '',
                    person: name => withFilledAbout(deps.macroPerson(name), name, values.aboutOf),
                    initial: desired, edited: changed, save: async () => {},
                    className: editorClass, label, placeholder, overlays, extensions: tab ? tabKeys() : [],
                });
                editor.place(Math.min(at, desired.length));
                editor.view.focus();
                detachActions = attachActions(editor.view.dom, { cancel: done });
                drawerStackChanged();
            }).catch(error => {
                if (stopped) return;
                console.error('The editor could not be loaded', error);
                done();
            });
            return {
                update(next) {
                    desired = next;
                    if (editor) {
                        const change = changeBetween(editor.view.state.doc.toString(), next);
                        if (change) editor.view.dispatch({ changes: change });
                    }
                },
                stop() {
                    if (stopped) return;
                    stopped = true;
                    detachActions?.();
                    editor?.stop();
                    drawerStackChanged();
                },
            };
        },
    };
}

/**
 * The change from one text to another as one replacement, from where they first differ to where they last do, so what
 * is selected outside it stays where it is
 * @param {string} from
 * @param {string} to
 * @returns {{ from: number, to: number, insert: string } | null} none when they are the same
 */
function changeBetween(from, to) {
    if (from === to) return null;
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
    return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

/** @type {Parameters<import('/ui/entry.js').NewUi['expandedText']>[1]['editor']} */
function expandedCssEditor(host, text, at, changed, done) {
    let desired = text;
    let stopped = false;
    let detachActions;
    /** @type {import('@codemirror/view').EditorView | undefined} */
    let editor;
    void import('../live-editor-lib.js').then(({ view, commands, search, autocomplete, cssEditorLanguage }) => {
        if (stopped) return;
        editor = new view.EditorView({
            parent: host,
            doc: desired,
            selection: { anchor: Math.min(at, desired.length) },
            extensions: [
                cssEditorLanguage(),
                commands.history(),
                view.lineNumbers(),
                autocomplete.autocompletion(),
                view.keymap.of([
                    ...search.searchKeymap,
                    ...commands.defaultKeymap.filter(binding => binding.run !== commands.simplifySelection),
                    ...commands.historyKeymap,
                ]),
                view.EditorView.editorAttributes.of({ class: 'expanded_css_editor' }),
                view.EditorView.contentAttributes.of({ 'aria-label': deps.t`Custom CSS`, spellcheck: 'false' }),
                view.EditorView.updateListener.of(update => {
                    if (update.docChanged && update.state.doc.toString() !== desired) {
                        desired = update.state.doc.toString();
                        changed(desired);
                    }
                }),
            ],
        });
        detachActions = attachActions(editor.dom, { cancel: done });
        editor.focus();
        drawerStackChanged();
    }).catch(error => {
        if (stopped) return;
        console.error('The CSS editor could not be loaded', error);
        done();
    });
    return {
        update(next) {
            desired = next;
            if (!editor) return;
            const change = changeBetween(editor.state.doc.toString(), next);
            if (change) editor.dispatch({ changes: change });
        },
        stop() {
            stopped = true;
            detachActions?.();
            editor?.destroy();
        },
    };
}

/**
 * Compatibility entry for legacy expand controls; Solid owns the layer, controls and widget cleanup.
 * @param {HTMLElement} field
 * @param {{tab?: boolean, modal?: boolean, focus?: () => void}} [options]
 */
export function openExpandedText(field, { tab = false, modal = false, focus = () => {} } = {}) {
    const contentEditable = field.matches('[contenteditable]');
    const source = /** @type {HTMLTextAreaElement} */ (field);
    return expandText({
        text: contentEditable ? field.innerText : source.value,
        kind: field.dataset.textBox === 'notes' ? 'notes' : 'literal',
        placeholder: field instanceof HTMLTextAreaElement ? field.placeholder : '',
        css: field.dataset.editorLanguage === 'css',
        macros: field.dataset.macros !== undefined,
        tab,
        modal,
        state: surfaces.get(field)?.state,
        changed(text) {
            if (contentEditable) field.innerText = text;
            else source.value = text;
            field.dispatchEvent(new Event('input', { bubbles: true }));
        },
        closed() {
            field.dispatchEvent(new Event('change', { bubbles: true }));
            focus();
        },
    });
}

/**
 * The open chat's macro scope for texts written with a persona, which `{{user}}` names.
 * @param {() => string} persona the persona's avatar, as it is now
 * @returns {() => import('./macro-values.js').MacroScope}
 */
export const personaScope = persona => () => ({ ...deps.macroScope(), persona: persona() });

/**
 * Opens a text in the expanded editor, its macros filled in from `scope`, by default the open chat's.
 * @param {object} options
 * @param {string} options.text
 * @param {'notes'|'literal'} [options.kind]
 * @param {string} [options.placeholder]
 * @param {boolean} [options.css] edited as CSS source
 * @param {boolean} [options.macros] whether it offers a preview with its names filled in
 * @param {boolean} [options.tab]
 * @param {boolean} [options.modal]
 * @param {{ read(): string, show(text: string): void }} [options.state] the text box it expands, which shows each change
 * @param {(text: string) => void} options.changed
 * @param {() => void} [options.closed]
 * @param {() => import('./macro-values.js').MacroScope} [options.scope] as it is now
 */
export function expandText({ text, kind = 'literal', placeholder = '', css = false, macros = false, tab = false, modal = false, state, changed, closed = () => {}, scope = () => deps.macroScope() }) {
    const ports = css ? { editor: expandedCssEditor } : promptTextPorts({ kind, placeholder, scope, tab,
        editorClass: 'expanded_editor_text macro_preview_content mes_text',
    });
    return newUi().expandedText(text, { ...ports, changed }, {
        modal,
        state,
        preview: macros ? async text => {
            const sources = nameMacrosIn(text);
            const { values } = await fetchMacroValues(sources, scope());
            return withNameValues(text, source => values[sources.indexOf(source)]);
        } : undefined,
        closed() {
            closed();
            drawerStackChanged();
        },
    });
}
