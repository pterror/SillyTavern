import { drawerStackChanged } from './drawer-stack.js';
import { handleLightboxImage } from './image-lightbox.js';
import { MacroValues } from './macro-values.js';
import { attachActions, onceStarted } from './new-ui-page.js';
import { cardTextSetup } from './message-text.js';
import { loadChatEditor } from './chat-text/editors.js';
import { editPosition, showText, stopText } from './chat-text/surface.js';
import { withFilledAbout } from './safe-macros.js';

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
 * @property {{ click_to_edit: boolean }} power_user
 * @property {import('./macro-pill.js').Translate} t
 */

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

/**
 * Makes a text box of each textarea under a root that says it is one, by `data-text-box`: `notes` for text drawn as a
 * card's description is, `literal` for text drawn as written
 * @param {ParentNode} root
 */
export function textBoxesIn(root) {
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
            changed(text) {
                pending = text;
                valueProperty.set?.call(textarea, text);
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
            },
            editAt: (event, element) => editPosition(event, element, deps.power_user.click_to_edit),
            image: handleLightboxImage,
            reader(element) {
                const scope = deps.macroScope();
                const values = new MacroValues(() => scope);
                let round = 0, stopped = false;
                return {
                    show(text) {
                        const current = ++round;
                        element.textContent = text;
                        void values.want(text).then(() => {
                            if (!stopped && current === round) showText(element, text, cardTextSetup(kind, {
                                values, person: name => deps.macroPerson(name),
                            }));
                        });
                    },
                    stop() { stopped = true; round++; stopText(element); },
                };
            },
            editor(element, text, at, changed, done) {
                const values = new MacroValues(() => deps.macroScope());
                let stopped = false, desired = text, editor = null, detachActions = null;
                void values.want(text);
                void loadChatEditor().then(({ chatEditor }) => {
                    if (stopped) return;
                    editor = chatEditor({
                        parent: element,
                        setup: cardTextSetup(kind, { values, person: name => deps.macroPerson(name) }),
                        macroValue: values.valueOf, macroValues: values, speaker: '',
                        person: name => withFilledAbout(deps.macroPerson(name), name, values.valueOf),
                        initial: desired, edited: changed, save: async () => {},
                        className: 'text_box_editor macro_preview_content mes_text', placeholder: textarea.placeholder,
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
                        if (editor && editor.view.state.doc.toString() !== next) {
                            editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: next } });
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
        });
        return () => { surface?.dispose(); surface = null; };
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
 * The shared editor on a field's text, for the expanded editor: the field's value (or, for an element that is
 * contenteditable, its text) is the editor's, each edit written back as typing in the field was
 * @param {HTMLElement} field the textarea, or the contenteditable element
 * @param {{ tab?: boolean }} [options] `tab`: Tab writes a tab character
 * @returns {{ element: HTMLElement, focus: () => void, stop: () => void }}
 */
export function expandedEditor(field, { tab = false } = {}) {
    const kind = field.dataset['textBox'] === 'notes' ? 'notes' : 'literal';
    const values = new MacroValues(() => deps.macroScope());
    const setup = cardTextSetup(kind, { values, person: name => deps.macroPerson(name) });
    const element = document.createElement('div');
    element.className = 'expanded_editor';
    const contentEditable = field.matches('[contenteditable]');
    const text = contentEditable ? field.innerText : /** @type {HTMLTextAreaElement} */ (field).value;
    /** @type {import('./chat-text/editor.js').ChatEditor | null} */
    let editor = null;
    let stopped = false;
    void values.want(text);
    void loadChatEditor().then(({ chatEditor, tabKeys }) => {
        if (stopped) return;
        editor = chatEditor({
            parent: element,
            setup,
            macroValue: values.valueOf,
            macroValues: values,
            speaker: '',
            person: name => withFilledAbout(deps.macroPerson(name), name, values.valueOf),
            initial: text,
            edited: (edited) => {
                if (contentEditable) field.innerText = edited;
                else /** @type {HTMLTextAreaElement} */ (field).value = edited;
                field.dispatchEvent(new Event('input', { bubbles: true }));
            },
            save: async () => {},
            className: 'expanded_editor_text macro_preview_content mes_text',
            placeholder: field instanceof HTMLTextAreaElement ? field.placeholder : '',
            extensions: tab ? tabKeys() : [],
        });
        editor.view.focus();
    });
    return {
        element,
        focus: () => editor?.view.focus(),
        stop() {
            stopped = true;
            editor?.stop();
        },
    };
}
