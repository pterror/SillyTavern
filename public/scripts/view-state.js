import { resolveSettings, stateSetting } from './settings-state.js';
import { PAGE_SETTINGS } from './page-setting-names.js';
import { VIEW_SETTINGS, schemaOf, settingNames } from './setting-schemas.js';

// Client-side cache of resolved settings, one per session: `oldPage` for the old page (its session follows the chat
// tab) and one per page tab in `tabSessions`. Holds VIEW_SETTINGS (open tab/drawer/panel, list filters and sorts) and,
// for `oldPage` only, PAGE_SETTINGS.

/**
 * @param {string | undefined} session undefined for the old page, which uses whatever session its requests carry
 */
function sessionSettings(session) {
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
            const resolved = session === undefined
                ? await resolveSettings({ names: [...PAGE_SETTINGS], set: VIEW_SETTINGS })
                : await resolveSettings({ set: VIEW_SETTINGS, session });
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
         * @param {string} [level] cascade level to write at; default: where the cascade edits the setting
         */
        set(name, value, level) {
            const before = answers.get(name);
            if (JSON.stringify(before?.value) === JSON.stringify(value)) return;
            answers.set(name, { value, level: before?.level ?? level ?? 'tab', from: 'override' });
            const previous = writing.get(name) ?? Promise.resolve();
            const run = previous.then(() => stateSetting(name, value, { ...(level ? { level } : {}), ...(session === undefined ? {} : { session }) })).then((stated) => {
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

const oldPage = sessionSettings(undefined);
/** @type {Map<string, ReturnType<typeof sessionSettings>>} by page tab session id */
const tabSessions = new Map();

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

/**
 * One family of view settings (`character_list/…`) in one session. Keys are the part after the slash (`page_size` for
 * `character_list/page_size`). Keys whose schema `editsAt` isn't 'first' are written at the 'user' level.
 * @typedef {object} ViewHandle
 * @property {string} family
 * @property {string | undefined} session undefined for the old page
 * @property {(key: string) => string} name full setting name for a key
 * @property {(key: string, fallback?: unknown) => unknown} get returns `fallback` when unset
 * @property {(key: string, value: unknown) => void} set updates immediately; undefined removes the value
 * @property {(key: string, watch: (value: unknown) => void) => () => void} watch calls back when the resolved value
 *   changes (not on this page's own writes); returns an unsubscribe function
 * @property {() => Promise<void>} refresh re-resolves the session's view settings (plus PAGE_SETTINGS for the old page)
 * @property {() => void} takeBack removes the family's values at the first level; keys written at 'user' are kept
 * @property {ViewStore} store ViewStore keyed by family key
 */

/**
 * Drops the cache for a closed page tab's session. Existing handles keep working on the dropped cache, but handles
 * created later get a fresh one.
 * @param {string} session page tab session id
 */
export function forgetViewSession(session) {
    tabSessions.delete(session);
}

/**
 * @param {string} family setting name prefix, without the slash
 * @param {{ session?: string }} [where] page tab session id; omit for the old page
 * @returns {ViewHandle}
 */
export function viewHandle(family, { session } = {}) {
    let settings = oldPage;
    if (session !== undefined) {
        settings = tabSessions.get(session) ?? sessionSettings(session);
        tabSessions.set(session, settings);
    }
    const name = (/** @type {string} */ key) => `${family}/${key}`;
    const level = (/** @type {string} */ key) => /** @type {any} */ (schemaOf(name(key)))?.editsAt === 'first' ? undefined : 'user';
    const get = (/** @type {string} */ key, /** @type {unknown} */ fallback = undefined) => settings.get(name(key), fallback);
    const set = (/** @type {string} */ key, /** @type {unknown} */ value) => settings.set(name(key), value, level(key));
    return Object.freeze({
        family,
        session,
        name,
        get,
        set,
        watch: (key, watch) => settings.watch(name(key), watch),
        refresh: () => settings.refresh(),
        takeBack() {
            for (const each of settingNames()) {
                const key = each.startsWith(`${family}/`) ? each.slice(family.length + 1) : null;
                if (key !== null && level(key) === undefined) settings.set(each, undefined);
            }
        },
        store: Object.freeze({ get: key => get(key), set }),
    });
}

