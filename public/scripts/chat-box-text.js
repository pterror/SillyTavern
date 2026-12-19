/**
 * `from`/`to` are offsets in the text before the change; `deleted` is the replaced text.
 * @typedef {{ from: number, to: number, insert: string, deleted: string }} BoxChange
 */

/**
 * Chat box text model. `replace` sets the text and drops pending editor edits. `heard` takes the server draft; the
 * editor rebases its edits newer than `includes` onto it.
 * @typedef {object} BoxText
 * @property {import('@pterror/interact-editor/text-editor').Text} port
 * @property {import('@pterror/interact-editor/text-editor').Edit} edited called for each editor edit
 * @property {() => string} text the editor's text; the stored text while no editor is bound or a `replace` is pending
 * @property {() => string | undefined} latest id of the latest editor edit
 * @property {(text: string) => void} replace
 * @property {(text: string, includes: string | undefined) => void} heard server draft, and the id of the latest editor
 *   edit it includes
 * @property {(text: string, id: string | undefined) => void} rebased server draft is now `text`; the editor's text
 *   counts as edit `id` on top of it
 * @property {(read: () => string) => void} bind
 */

/**
 * @param {string} [initial]
 * @param {() => void} [changed] called after each editor edit is applied
 * @returns {BoxText}
 */
export function boxText(initial = '', changed = () => {}) {
    let current = initial;
    /** @type {string | undefined} */
    let latest;
    let lastSave = { text: initial, includes: latest };
    /** @type {(() => string) | null} */
    let read = null;
    let replaced = false;
    /** @type {Set<() => void>} */
    const listeners = new Set();
    const tell = () => {
        for (const listener of listeners) listener();
    };
    return {
        port: {
            get: () => lastSave,
            watch(listener) {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        edited(changes, id) {
            for (const change of [...changes].reverse()) current = current.slice(0, change.from) + change.insert + current.slice(change.to);
            latest = id;
            replaced = false;
            changed();
        },
        text: () => (read && !replaced ? read() : current),
        latest: () => latest,
        replace(text) {
            current = text;
            lastSave = { text, includes: latest };
            tell();
            if (read) {
                replaced = true;
                queueMicrotask(() => {
                    replaced = false;
                });
            }
        },
        rebased(text, id) {
            lastSave = { text, includes: undefined };
            latest = id ?? latest;
        },
        heard(text, includes) {
            lastSave = { text, includes };
            if (!read) current = text;
            tell();
        },
        bind(reader) {
            read = reader;
        },
    };
}
