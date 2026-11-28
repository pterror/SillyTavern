import { resolveSettings, stateSetting } from './settings-state.js';

// How the page is shown (which tab, drawer or panel is open, a list's filters and sorts) is settings under `view/`,
// read with the page's settings and stated at the first level of each one's order: the tab unless an order says.

/** @type {Map<string, import('./settings-state.js').SettingAnswer>} */
const answers = new Map();

/** @type {Map<string, Promise<void>>} */
const writing = new Map();

/**
 * @param {Record<string, import('./settings-state.js').SettingAnswer> | undefined} resolved the view settings the
 *   page's settings were answered with
 */
export function takeViewState(resolved) {
    answers.clear();
    for (const [name, answer] of Object.entries(resolved ?? {})) answers.set(name, answer);
}

/**
 * Reads the view state again, as the tab's line now has it: a statement at the chat's messages or bookmarks can
 * change it. A name with a write on its way keeps what the page shows.
 */
export async function refreshViewState() {
    const resolved = await resolveSettings({ prefixes: ['view/'] });
    for (const name of answers.keys()) if (!Object.hasOwn(resolved, name) && !writing.has(name)) answers.delete(name);
    for (const [name, answer] of Object.entries(resolved)) if (!writing.has(name)) answers.set(name, answer);
}

/**
 * @template T
 * @param {string} name under `view/`
 * @param {T} fallback the value when nothing states one
 * @returns {T | unknown}
 */
export function viewState(name, fallback) {
    const answer = answers.get(name);
    return answer && answer.value !== undefined ? answer.value : fallback;
}

/**
 * Shows the change at once and states it; a name's writes go one after another, so the last made is the one kept.
 * @param {string} name under `view/`
 * @param {unknown} value undefined takes the statement back
 */
export function setViewState(name, value) {
    const before = answers.get(name);
    if (JSON.stringify(before?.value) === JSON.stringify(value)) return;
    answers.set(name, { value, level: before?.level ?? 'tab', from: 'override' });
    const previous = writing.get(name) ?? Promise.resolve();
    const run = previous.then(() => stateSetting(name, value)).then((answer) => {
        if (writing.get(name) === run) answers.set(name, answer);
    }, (error) => {
        console.error(`Could not keep ${name}:`, error);
    }).finally(() => {
        if (writing.get(name) === run) writing.delete(name);
    });
    writing.set(name, run);
}

/**
 * View state as a store of strings by key, each kept as the setting `view/<key>`, for the modules that keep theirs so.
 * @type {{ getItem(key: string): string | null, setItem(key: string, value: unknown): void, removeItem(key: string): void, keysWithPrefix(prefix: string): string[] }}
 */
export const viewStorage = {
    getItem(key) {
        const value = viewState(`view/${key}`, null);
        return value === null ? null : String(value);
    },
    setItem(key, value) {
        setViewState(`view/${key}`, String(value));
    },
    removeItem(key) {
        setViewState(`view/${key}`, undefined);
    },
    keysWithPrefix(prefix) {
        return [...answers].filter(([name, answer]) => name.startsWith(`view/${prefix}`) && answer.value !== undefined).map(([name]) => name.slice('view/'.length));
    },
};
