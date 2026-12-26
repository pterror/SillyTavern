import { attachActions, onceStarted, newUi } from './new-ui-page.js';
import { textCount } from './text-count.js';

/** @typedef {import('/ui/entry.js').NewUi} NewUi */

/**
 * Prompt text boxes (persona description, author's note, prompts, story string, overrides) render like card fields:
 * the reader shows the text, and the shared editor opens on edit. Solid owns values, edit state, controls and widget
 * lifetimes. The textarea stays as a compatibility boundary for legacy settings code: writes to it publish values,
 * reads return the current surface value, and editor changes are mirrored back as input events.
 */

/**
 * @typedef {object} TextBoxDeps
 * @property {(strings: TemplateStringsArray, ...values: any[]) => string} t
 * @property {(text: string) => Promise<{ count: number, tokenizer: unknown, key: string | null }>} countTokens server
 *   count for unsaved text; never rejects
 */

/** Typing debounce before counting unsaved text, in milliseconds. */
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
 * Calls `textBox` on each textarea under `root` with `data-text-box`: `notes` renders like a card description,
 * `literal` renders the text as written.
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
            ...promptTextPorts({ reads: kind, placeholder: textarea.placeholder, editorClass: 'text_box_editor macro_preview_content mes_text' }),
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
 * @param {Parameters<NewUi['texts']['box']>[0]} options
 * @returns {ReturnType<NewUi['texts']['box']>}
 */
const promptTextPorts = options => newUi().texts.box({
    count: (host, { draft = false } = {}) => textCount(host, { t: deps.t, ...(draft ? { draft: { count: deps.countTokens, after: DRAFT_COUNT_AFTER_MS } } : {}) }),
    ...options,
});

/**
 * Minimal single replacement turning `from` into `to` (common prefix and suffix trimmed), so a selection outside the
 * changed range keeps its position.
 * @param {string} from
 * @param {string} to
 * @returns {{ from: number, to: number, insert: string } | null} null when equal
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
    }).catch(error => {
        if (stopped) return;
        console.error('expandedCssEditor: failed to load editor', error);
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
 * Opens `text` in the expanded editor.
 * @param {object} options
 * @param {string} options.text
 * @param {'notes'|'literal'} [options.kind]
 * @param {string} [options.placeholder]
 * @param {boolean} [options.css] edit as CSS source
 * @param {boolean} [options.macros] offer a preview with macros filled in
 * @param {boolean} [options.tab]
 * @param {boolean} [options.modal]
 * @param {{ read(): string, show(text: string): void }} [options.state] the text box being expanded; receives each change
 * @param {(text: string) => void} options.changed
 * @param {() => void} [options.closed]
 */
function expandText({ text, kind = 'literal', placeholder = '', css = false, macros = false, tab = false, modal = false, state, changed, closed = () => {} }) {
    const ports = css ? { editor: expandedCssEditor } : promptTextPorts({ reads: kind, placeholder, tab,
        editorClass: 'expanded_editor_text macro_preview_content mes_text',
    });
    return newUi().expandedText(text, { ...ports, changed }, {
        modal,
        state,
        preview: macros ? newUi().texts.filled : undefined,
        closed() {
            closed();
        },
    });
}
