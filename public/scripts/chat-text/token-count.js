import { state as cmState, view as cmView } from '../../live-editor-lib.js';

const { Compartment, StateEffect } = cmState;
const { EditorView } = cmView;

/** How long typing pauses before the text as typed is counted, in milliseconds */
const COUNT_AFTER_MS = 400;

/**
 * @typedef {object} TokenCounting
 * @property {(text: string) => Promise<{ count: number, tokenizer: unknown }>} count the text's count as the server
 *   counts it, and the tokenizer that counted it
 * @property {(element: HTMLElement, tokenizer: unknown) => void} basis marks a shown count with how it was counted
 * @property {string} label what the count is of, after its number
 */

/**
 * The count of an editor's text, counted again after each pause in its edits. Its element keeps one size whatever it
 * shows; `aria-busy` while the text as it is now hasn't been counted.
 * @param {import('@codemirror/view').EditorView} view
 * @param {TokenCounting} counting
 * @returns {{ element: HTMLElement, stop: () => void }}
 */
export function tokenCount(view, counting) {
    const element = document.createElement('span');
    element.className = 'chat-editor-count';
    const value = document.createElement('span');
    value.className = 'chat-editor-count-value';
    element.append(value, ` ${counting.label}`);

    let asked = 0;
    let stopped = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;

    const count = async () => {
        timer = undefined;
        const text = view.state.doc.toString();
        const round = ++asked;
        const counted = text === '' ? { count: 0, tokenizer: null } : await counting.count(text);
        if (stopped || round !== asked) return;
        value.textContent = String(counted.count);
        counting.basis(value, counted.tokenizer);
        element.removeAttribute('aria-busy');
    };
    const later = () => {
        element.setAttribute('aria-busy', 'true');
        clearTimeout(timer);
        timer = setTimeout(count, COUNT_AFTER_MS);
    };

    const slot = new Compartment();
    view.dispatch({
        effects: StateEffect.appendConfig.of(slot.of(EditorView.updateListener.of((update) => {
            if (update.docChanged) later();
        }))),
    });
    element.setAttribute('aria-busy', 'true');
    void count();

    return {
        element,
        stop() {
            stopped = true;
            clearTimeout(timer);
            if (slot.get(view.state) !== undefined) view.dispatch({ effects: slot.reconfigure([]) });
        },
    };
}
