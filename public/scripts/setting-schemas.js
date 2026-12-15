import { SETTINGS } from '../../packages/areas/settings/settings-data.js';

// Every setting the app knows, by its name, with its metadata, as packages/areas/settings/settings-data.js lists them
// (docs/design/settings.md, Schemas). Shared: the server reads settings with it, and the page can show the settings a
// predicate matches. A name no entry has is no setting.

/** @typedef {import('../../packages/areas/settings/settings-data.js').SettingData} SettingData */

/** The settings of how the page is shown, as a predicate. */
export const VIEW_SETTINGS = Object.freeze({ key: 'view', equals: true });

/**
 * @param {unknown} value
 */
function frozen(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const inner of Object.values(value)) frozen(inner);
    }
    return value;
}
for (const data of Object.values(SETTINGS)) frozen(data);

// TODO: the page's view settings (`view/<key>`) await a decision on their names; until then every name under `view/`
// is one, stated at the first level that is on.
const VIEW = Object.freeze({ view: true, editsAt: /** @type {const} */ ('first') });

/**
 * A setting's metadata, or undefined for a name that is no setting.
 * @param {string} name
 * @returns {(SettingData & import('../../src/settings-cascade.js').Schema & { view?: true }) | undefined}
 */
export function schemaOf(name) {
    if (Object.hasOwn(SETTINGS, name)) return /** @type {any} */ (SETTINGS[name]);
    if (name.startsWith('view/')) return VIEW;
    return undefined;
}

/** Every setting's name, in the order listed. */
const NAMES = Object.freeze(Object.keys(SETTINGS));

/**
 * @returns {readonly string[]}
 */
export function settingNames() {
    return NAMES;
}

const BY_PAGE = new Map(Object.entries(SETTINGS).flatMap(([name, data]) => (data.page ?? []).map(path => /** @type {[string, string]} */ ([path, name]))));

/**
 * The setting a path of the page's settings holds.
 * @param {string} path
 * @returns {string | undefined}
 */
export function settingAtPage(path) {
    return BY_PAGE.get(path);
}

/**
 * The paths of the page's settings that hold a setting.
 * @param {string} name
 * @returns {readonly string[]}
 */
export function pagePathsOf(name) {
    return schemaOf(name)?.page ?? [];
}

/**
 * The defaults of the settings the page holds under a path of its settings, in the page's shape: a new object each
 * call, which the caller may change.
 * @param {string} container e.g. `power_user` or `power_user.reasoning`
 * @returns {Record<string, any>}
 */
export function pageDefaults(container) {
    /** @type {Record<string, any>} */
    const out = {};
    for (const data of Object.values(SETTINGS)) {
        if (data.default === undefined) continue;
        for (const path of data.page ?? []) {
            if (!path.startsWith(`${container}.`)) continue;
            const keys = path.slice(container.length + 1).split('.');
            const last = /** @type {string} */ (keys.pop());
            let into = out;
            for (const key of keys) into = into[key] ??= {};
            into[last] = structuredClone(data.default);
        }
    }
    return out;
}
