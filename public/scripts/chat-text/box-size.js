import { view as cmView } from '../../live-editor-lib.js';

const { EditorView } = cmView;

/**
 * Grows the editor with its content up to `maxHeight`, then scrolls.
 * @param {string} maxHeight a CSS length
 * @returns {import('@codemirror/state').Extension}
 */
export function boxSize(maxHeight) {
    return EditorView.theme({ '&': { maxHeight }, '.cm-scroller': { overflow: 'auto' } });
}
