/**
 * @typedef {object} SavedText
 * @property {import('@pterror/interact-editor/text-editor').Text} port the last saved text, with the id of the newest edit
 *   it includes
 * @property {(text: string, id: string | undefined, sent: number) => void} saved call with each save's response
 */

/**
 * Text port for an editor persisted by the page's own save. `sent` orders saves: a response to a save older than one
 * already applied is ignored, so the text never regresses.
 * @param {string} initial stored text when the editor opens
 * @returns {SavedText}
 */
export function savedText(initial) {
    let lastSave = { text: initial, includes: /** @type {string | undefined} */ (undefined) };
    let newest = 0;
    /** @type {Set<() => void>} */
    const listeners = new Set();
    return {
        port: {
            get: () => lastSave,
            watch(listener) {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        saved(text, id, sent) {
            if (sent <= newest) return;
            newest = sent;
            lastSave = { text, includes: id };
            for (const listener of listeners) listener();
        },
    };
}

