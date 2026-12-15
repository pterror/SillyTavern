import { resolveSettings, stateSetting } from './settings-state.js';
import { PAGE_SETTINGS } from './page-setting-names.js';
import { VIEW_SETTINGS } from './setting-schemas.js';

// The settings the page reads by name, as they resolve for its tab: how the page is shown (which tab, drawer or panel
// is open, a list's filters and sorts) under `view/`, stated at the first level of each one's order (the tab unless an
// order says), and the settings areas in PAGE_SETTINGS, stated where the cascade edits them.

/** @type {Map<string, import('./settings-state.js').SettingAnswer>} */
const answers = new Map();

/** @type {Map<string, Promise<void>>} */
const writing = new Map();

/** @type {Map<string, Set<(value: unknown) => void>>} */
const watchers = new Map();

/**
 * @param {string} name
 * @param {import('./settings-state.js').SettingAnswer | undefined} answer
 */
function answer(name, next) {
    const before = answers.get(name)?.value;
    if (next === undefined) answers.delete(name);
    else answers.set(name, next);
    if (JSON.stringify(before) !== JSON.stringify(next?.value)) for (const watch of watchers.get(name) ?? []) watch(next?.value);
}

/**
 * @param {Record<string, import('./settings-state.js').SettingAnswer> | undefined} resolved the settings the page's
 *   settings were answered with
 */
export function takeViewState(resolved) {
    answers.clear();
    for (const [name, answer] of Object.entries(resolved ?? {})) answers.set(name, answer);
}

/**
 * Reads the settings again, as the tab's line now has them: a statement at the chat's messages or bookmarks can
 * change them. A name with a write on its way keeps what the page shows.
 */
export async function refreshViewState() {
    const resolved = await resolveSettings({ names: [...PAGE_SETTINGS], set: VIEW_SETTINGS });
    for (const name of [...answers.keys()]) if (!Object.hasOwn(resolved, name) && !writing.has(name)) answer(name, undefined);
    for (const [name, resolvedAnswer] of Object.entries(resolved)) if (!writing.has(name)) answer(name, resolvedAnswer);
}

/**
 * @template T
 * @param {string} name under `view/`, or one of PAGE_SETTINGS
 * @param {T} fallback the value when nothing states one
 * @returns {T | unknown}
 */
export function viewState(name, fallback) {
    const answer = answers.get(name);
    return answer && answer.value !== undefined ? answer.value : fallback;
}

/**
 * Calls back with a setting's value each time it resolves to another one (a write of this page's is not one).
 * @param {string} name
 * @param {(value: unknown) => void} watch
 */
export function watchViewState(name, watch) {
    const named = watchers.get(name) ?? new Set();
    named.add(watch);
    watchers.set(name, named);
}

/**
 * Shows the change at once and states it; a name's writes go one after another, so the last made is the one kept.
 * @param {string} name under `view/`, or one of PAGE_SETTINGS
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
