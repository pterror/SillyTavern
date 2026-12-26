import { resolveSettings, stateSetting } from './settings-state.js';
import { PAGE_SETTINGS } from './page-setting-names.js';
import { VIEW_SETTINGS } from './setting-schemas.js';

// Client-side cache of the old page's resolved settings, VIEW_SETTINGS (open tab/drawer/panel, list filters and sorts)
// and PAGE_SETTINGS, for the session its requests carry.

function resolvedSettings() {
    /** @type {Map<string, import('./settings-state.js').SettingAnswer>} */
    const answers = new Map();
    /** @type {Map<string, Promise<void>>} */
    const writing = new Map();
    /** @type {Map<string, Set<(value: unknown) => void>>} */
    const watchers = new Map();

    /**
     * @param {string} name
     * @param {import('./settings-state.js').SettingAnswer | undefined} next
     */
    const answer = (name, next) => {
        const before = answers.get(name)?.value;
        if (next === undefined) answers.delete(name);
        else answers.set(name, next);
        if (JSON.stringify(before) !== JSON.stringify(next?.value)) for (const watch of watchers.get(name) ?? []) watch(next?.value);
    };

    return {
        /** @param {Record<string, import('./settings-state.js').SettingAnswer> | undefined} resolved */
        take(resolved) {
            answers.clear();
            for (const [name, resolvedAnswer] of Object.entries(resolved ?? {})) answers.set(name, resolvedAnswer);
        },
        /** Re-resolves all settings; names with a pending write keep their local value. */
        async refresh() {
            const resolved = await resolveSettings({ names: [...PAGE_SETTINGS], set: VIEW_SETTINGS });
            for (const name of [...answers.keys()]) if (!Object.hasOwn(resolved, name) && !writing.has(name)) answer(name, undefined);
            for (const [name, resolvedAnswer] of Object.entries(resolved)) if (!writing.has(name)) answer(name, resolvedAnswer);
        },
        /** @param {string} name @param {unknown} fallback */
        get(name, fallback) {
            const held = answers.get(name);
            return held && held.value !== undefined ? held.value : fallback;
        },
        /**
         * @param {string} name
         * @param {(value: unknown) => void} watch
         * @returns {() => void} stops watching
         */
        watch(name, watch) {
            const named = watchers.get(name) ?? new Set();
            named.add(watch);
            watchers.set(name, named);
            return () => named.delete(watch);
        },
        /**
         * @param {string} name
         * @param {unknown} value
         */
        set(name, value) {
            const before = answers.get(name);
            if (JSON.stringify(before?.value) === JSON.stringify(value)) return;
            answers.set(name, { value, level: before?.level ?? 'tab', from: 'override' });
            const previous = writing.get(name) ?? Promise.resolve();
            const run = previous.then(() => stateSetting(name, value)).then((stated) => {
                if (writing.get(name) === run) answers.set(name, stated);
            }, (error) => {
                console.error(`viewState: failed to write ${name}:`, error);
            }).finally(() => {
                if (writing.get(name) === run) writing.delete(name);
            });
            writing.set(name, run);
        },
    };
}

const oldPage = resolvedSettings();

/**
 * @param {Record<string, import('./settings-state.js').SettingAnswer> | undefined} resolved the page's initial settings
 *   response
 */
export function takeViewState(resolved) {
    oldPage.take(resolved);
}

/**
 * Re-resolves the old page's settings, e.g. after the chat or a bookmark changes the cascade. Names with a pending
 * write keep their local value.
 */
export function refreshViewState() {
    return oldPage.refresh();
}

/**
 * @template T
 * @param {string} name a view setting or a PAGE_SETTINGS name
 * @param {T} fallback returned when the setting has no value
 * @returns {T | unknown}
 */
export function viewState(name, fallback) {
    return oldPage.get(name, fallback);
}

/**
 * Calls `watch` when the setting's resolved value changes; this page's own writes don't trigger it.
 * @param {string} name
 * @param {(value: unknown) => void} watch
 * @returns {() => void} stops watching
 */
export function watchViewState(name, watch) {
    return oldPage.watch(name, watch);
}

/**
 * Updates the local value immediately, then writes it. Writes to one name are serialized, so the last one wins.
 * @param {string} name a view setting or a PAGE_SETTINGS name
 * @param {unknown} value undefined removes the stored value
 */
export function setViewState(name, value) {
    oldPage.set(name, value);
}

/**
 * Store interface over the old page's view settings. `get` returns undefined when unset; `set(name, undefined)`
 * removes the value.
 * @typedef {{ get(name: string): unknown, set(name: string, value: unknown): void }} ViewStore
 */

/** @type {ViewStore} */
export const viewStore = Object.freeze({ get: name => viewState(name, undefined), set: (name, value) => setViewState(name, value) });
