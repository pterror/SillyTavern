import { autocomplete as cmAutocomplete, state as cmState, view as cmView } from '../../live-editor-lib.js';

const { completionStatus, closeCompletion } = cmAutocomplete;
const { Prec } = cmState;
const { keymap } = cmView;

/**
 * Lets Escape through to the page while completions are pending but not shown. CodeMirror would otherwise consume it
 * to cancel the request, so Escape right after typing would appear to do nothing.
 * @returns {import('@codemirror/state').Extension}
 */
export function escapePastPendingSuggestions() {
    return Prec.highest(keymap.of([{
        key: 'Escape',
        run(view) {
            if (completionStatus(view.state) === 'pending') closeCompletion(view);
            return false;
        },
    }]));
}
