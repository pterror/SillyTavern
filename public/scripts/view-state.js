import { resolveSettings, stateSetting } from './settings-state.js';
import { PAGE_SETTINGS } from './page-setting-names.js';
import { VIEW_SETTINGS, schemaOf, settingNames } from './setting-schemas.js';

// The settings the page reads by name, as they resolve for a tab: how the page is shown (which tab, drawer or panel
// is open, a list's filters and sorts), the view settings, stated at the first level of each one's order (the tab
// unless an order says), and, for the old page's session, the settings areas in PAGE_SETTINGS, stated where the
// cascade edits them. Each session the page shows views of has its own answers: the old page's (the chat tab's, which
// moves with it) and each page tab's.

/**
 * One session's settings as the page holds them.
 * @param {string | undefined} session undefined: the old page's, whichever session its requests name at the time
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
        /** Reads the settings again; a name with a write on its way keeps what the page shows. */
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
         * @param {string} [level] where it is stated; else where the cascade edits it
         */
        set(name, value, level) {
            const before = answers.get(name);
            if (JSON.stringify(before?.value) === JSON.stringify(value)) return;
            answers.set(name, { value, level: before?.level ?? level ?? 'tab', from: 'override' });
            const previous = writing.get(name) ?? Promise.resolve();
            const run = previous.then(() => stateSetting(name, value, { ...(level ? { level } : {}), ...(session === undefined ? {} : { session }) })).then((stated) => {
                if (writing.get(name) === run) answers.set(name, stated);
            }, (error) => {
                console.error(`Could not keep ${name}:`, error);
            }).finally(() => {
                if (writing.get(name) === run) writing.delete(name);
            });
            writing.set(name, run);
        },
    };
}

const oldPage = sessionSettings(undefined);
/** @type {Map<string, ReturnType<typeof sessionSettings>>} the page tabs' sessions', by session */
const tabSessions = new Map();

/**
 * @param {Record<string, import('./settings-state.js').SettingAnswer> | undefined} resolved the settings the page's
 *   settings were answered with
 */
export function takeViewState(resolved) {
    oldPage.take(resolved);
}

/**
 * Reads the old page's settings again, as the tab's line now has them: a statement at the chat's messages or bookmarks
 * can change them. A name with a write on its way keeps what the page shows.
 */
export function refreshViewState() {
    return oldPage.refresh();
}

/**
 * @template T
 * @param {string} name a view setting's, or one of PAGE_SETTINGS
 * @param {T} fallback the value when nothing states one
 * @returns {T | unknown}
 */
export function viewState(name, fallback) {
    return oldPage.get(name, fallback);
}

/**
 * Calls back with a setting's value each time it resolves to another one (a write of this page's is not one).
 * @param {string} name
 * @param {(value: unknown) => void} watch
 * @returns {() => void} stops watching
 */
export function watchViewState(name, watch) {
    return oldPage.watch(name, watch);
}

/**
 * Shows the change at once and states it; a name's writes go one after another, so the last made is the one kept.
 * @param {string} name a view setting's, or one of PAGE_SETTINGS
 * @param {unknown} value undefined takes the statement back
 */
export function setViewState(name, value) {
    oldPage.set(name, value);
}

/**
 * The view settings as a store, for the modules handed one: `get` a setting's value, undefined when nothing states it;
 * `set` states it, undefined taking the statement back.
 * @typedef {{ get(name: string): unknown, set(name: string, value: unknown): void }} ViewStore
 */

/** @type {ViewStore} */
export const viewStore = Object.freeze({ get: name => viewState(name, undefined), set: (name, value) => setViewState(name, value) });

/**
 * A family of view settings (`character_list/…`) as one session resolves them. Keys are the names' last parts
 * (`page_size` for `character_list/page_size`). A key whose schema doesn't edit it at the first level is stated at the
 * user's.
 * @typedef {object} ViewHandle
 * @property {string} family
 * @property {string | undefined} session undefined: the old page's
 * @property {(key: string) => string} name the setting's whole name
 * @property {(key: string, fallback?: unknown) => unknown} get the value; `fallback` when nothing states one
 * @property {(key: string, value: unknown) => void} set states it at once; undefined takes the statement back
 * @property {(key: string, watch: (value: unknown) => void) => () => void} watch calls back each time it resolves to
 *   another value (not on this page's own writes); the function returned stops it
 * @property {() => Promise<void>} refresh reads the session's view settings again (the old page's: its page settings
 *   too)
 * @property {() => void} takeBack takes back the family's statements at the first level, the tab's: the keys stated at
 *   the user's are kept
 * @property {ViewStore} store the same by key, for the modules handed a store
 */

/**
 * Lets go of what the page holds of a session it no longer shows (its tab is closed). A handle made for it before
 * keeps working on what it held, but no longer shares it with handles made after.
 * @param {string} session a page tab's
 */
export function forgetViewSession(session) {
    tabSessions.delete(session);
}

/**
 * @param {string} family the names' first part, without its slash
 * @param {{ session?: string }} [where] `session`: a page tab's; the old page's when absent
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

