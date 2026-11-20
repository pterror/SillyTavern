import { drawerStackChanged } from './drawer-stack.js';
import { MacroValues } from './macro-values.js';
import { attachActions } from './new-ui-page.js';
import { cardTextSetup } from './message-text.js';
import { loadChatEditor } from './chat-text/editors.js';
import { editPosition, showText, stopText } from './chat-text/surface.js';
import { withFilledAbout } from './safe-macros.js';

/**
 * Prompt text boxes (persona description, author's note, prompts, story string, overrides) shown as card fields are: the
 * text drawn by the reader, edited in the shared editor when the person starts an edit (the pencil, a click when click
 * to edit is on, a double-click when it is off). The textarea stays the box's value for the code that reads and writes
 * it; its edits are written into it, as typing in it was, and a write to it redraws the reader.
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
    for (const textarea of root.querySelectorAll('textarea[data-text-box]')) {
        if (textarea instanceof HTMLTextAreaElement) textBox(textarea);
    }
}

/**
 * @param {string} icon
 * @param {string} title
 * @returns {HTMLElement}
 */
function button(icon, title) {
    const element = document.createElement('i');
    element.className = `fa-solid ${icon} right_menu_button`;
    element.title = title;
    element.setAttribute('role', 'button');
    element.tabIndex = 0;
    return element;
}

/**
 * @param {HTMLTextAreaElement} textarea
 * @returns {(() => void) | undefined} Dispose a dynamically mounted field and its editor/reader.
 */
export function textBox(textarea) {
    if (made.has(textarea) || !deps) return;
    made.add(textarea);
    const kind = textarea.dataset['textBox'] === 'notes' ? 'notes' : 'literal';
    const values = new MacroValues(() => deps.macroScope());
    const setup = () => cardTextSetup(kind, {
        values,
        person: name => deps.macroPerson(name),
    });

    const holder = document.createElement('div');
    holder.className = 'text_box';
    const bar = document.createElement('div');
    bar.className = 'text_box_bar';
    const edit = button('fa-pencil', deps.t`Edit`);
    const done = button('fa-check', deps.t`Confirm`);
    const cancel = button('fa-xmark', deps.t`Cancel`);
    bar.append(edit, done, cancel);
    const view = document.createElement('div');
    view.className = 'text_box_view field_preview macro_preview_content mes_text';
    holder.append(bar, view);
    textarea.after(holder);
    textarea.classList.add('text_box_source');

    /** @type {{ editor: import('./chat-text/editor.js').ChatEditor | null, original: string, ended: boolean } | null} */
    let editing = null;
    let drawn = 0;
    let disposed = false;

    const show = () => {
        if (disposed) return;
        done.hidden = cancel.hidden = editing === null;
        edit.hidden = editing !== null;
        view.hidden = editing !== null;
        if (editing) return;
        const text = valueProperty.get?.call(textarea) ?? '';
        const round = ++drawn;
        view.classList.toggle('field_preview_empty', text === '');
        if (text === '') {
            stopText(view);
            view.textContent = textarea.placeholder;
            return;
        }
        void values.want(text).then(() => {
            if (!disposed && round === drawn && !editing) showText(view, text, setup());
        });
    };

    /** @param {string} text */
    const write = (text) => {
        valueProperty.set?.call(textarea, text);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    };

    Object.defineProperty(textarea, 'value', {
        configurable: true,
        get: () => valueProperty.get?.call(textarea),
        set(text) {
            valueProperty.set?.call(textarea, text);
            if (editing?.editor) {
                const { view: editorView } = editing.editor;
                if (editorView.state.doc.toString() !== String(text)) {
                    editorView.dispatch({ changes: { from: 0, to: editorView.state.doc.length, insert: String(text ?? '') } });
                }
            }
            show();
        },
    });

    /** @param {number} at */
    const begin = async (at) => {
        if (disposed || editing) return;
        const text = textarea.value;
        const current = { editor: null, original: text, ended: false };
        editing = current;
        show();
        try {
            const { chatEditor } = await loadChatEditor();
            if (current.ended) return;
            const editor = chatEditor({
                parent: holder,
                setup: setup(),
                macroValue: values.valueOf,
                macroValues: values,
                speaker: '',
                person: name => withFilledAbout(deps.macroPerson(name), name, values.valueOf),
                initial: text,
                edited: edited => write(edited),
                save: async () => {},
                className: 'text_box_editor macro_preview_content mes_text',
                placeholder: textarea.placeholder,
            });
            current.editor = editor;
            bar.after(editor.view.dom.closest('.chat-editor') ?? editor.view.dom);
            editor.place(Math.min(at, text.length));
            editor.view.focus();
            attachActions(editor.view.dom, { cancel: () => end(false) });
            drawerStackChanged();
        } catch (error) {
            console.error('The editor could not be loaded', error);
            end(false);
        }
    };

    /** @param {boolean} revert */
    const end = (revert) => {
        const current = editing;
        if (!current) return;
        current.ended = true;
        current.editor?.stop();
        editing = null;
        if (revert && textarea.value !== current.original) write(current.original);
        show();
        drawerStackChanged();
    };

    edit.addEventListener('click', () => void begin(0));
    done.addEventListener('click', () => end(false));
    cancel.addEventListener('click', () => end(true));
    for (const type of /** @type {const} */ (['click', 'dblclick'])) {
        view.addEventListener(type, (event) => {
            const at = editPosition(event, view, deps.power_user.click_to_edit);
            if (at !== null) void begin(at);
        });
    }
    show();
    return () => {
        disposed = true;
        drawn++;
        end(false);
        stopText(view);
        holder.remove();
        textarea.classList.remove('text_box_source');
        Reflect.deleteProperty(textarea, 'value');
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
