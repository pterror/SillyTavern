import { SETTINGS } from '../packages/features/settings/settings-index.js';
import { PAGE_DEFAULTS, PAGE_PATHS } from '../packages/features/settings/upstream-paths.js';

// Lookups over SETTINGS from packages/features/settings/settings-index.js and over the page paths of upstream-paths.js.
// Shared by server and page. A name missing from SETTINGS is not a setting.

/** @typedef {import('../packages/features/settings/settings-index.js').SettingData} SettingData */

/** Predicate matching display settings (schema `view: true`). */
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

/**
 * @param {string} name
 * @returns {(SettingData & import('./settings-cascade.js').Schema) | undefined}
 */
export function schemaOf(name) {
    return Object.hasOwn(SETTINGS, name) ? /** @type {any} */ (SETTINGS[name]) : undefined;
}

/** In settings-index.js order. */
const NAMES = Object.freeze(Object.keys(SETTINGS));

/**
 * @returns {readonly string[]}
 */
export function settingNames() {
    return NAMES;
}

const BY_PAGE = new Map(Object.entries(PAGE_PATHS).flatMap(([name, paths]) => paths.map(path => /** @type {[string, string]} */ ([path, name]))));

/**
 * Maps a page settings path (e.g. `power_user.theme`) to its setting name.
 * @param {string} path
 * @returns {string | undefined}
 */
export function settingAtPage(path) {
    return BY_PAGE.get(path);
}

/**
 * @param {string} name
 * @returns {readonly string[]}
 */
export function pagePathsOf(name) {
    return Object.hasOwn(PAGE_PATHS, name) ? PAGE_PATHS[name] : [];
}

/**
 * Returns the setting's key within `container` (`oai_settings`, `textgenerationwebui_settings`, ...). Pass `key` for
 * settings with several paths in one container (e.g. the model, one key per API type). Throws unless `key` is one of
 * them, or, without `key`, unless there is exactly one.
 * @param {import('../packages/features/settings/setting.js').SettingDeclaration} declaration
 * @param {string} container
 * @param {string} [key]
 * @returns {string}
 */
export function pageKeyOf(declaration, container, key) {
    const keys = pagePathsOf(declaration.name).filter(path => path.startsWith(`${container}.`)).map(path => path.slice(container.length + 1));
    if (key === undefined ? keys.length !== 1 : !keys.includes(key)) throw new Error(`pageKeyOf: ${declaration.name} has no key ${key ?? '(unique)'} in ${container}`);
    return key ?? keys[0];
}

/**
 * Default for one page path: PAGE_DEFAULTS[path] if present (e.g. per-API-type model), else the setting's `default`.
 * @param {string} name
 * @param {string} path
 * @returns {unknown}
 */
export function pageDefaultAt(name, path) {
    return Object.hasOwn(PAGE_DEFAULTS, path) ? PAGE_DEFAULTS[path] : schemaOf(name)?.default;
}

/**
 * Builds the nested defaults object for every setting under `container`. Returns a fresh object the caller may mutate.
 * @param {string} container e.g. `power_user` or `power_user.reasoning`
 * @returns {Record<string, any>}
 */
export function pageDefaults(container) {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [name, paths] of Object.entries(PAGE_PATHS)) {
        for (const path of paths) {
            if (!path.startsWith(`${container}.`) || pageDefaultAt(name, path) === undefined) continue;
            const keys = path.slice(container.length + 1).split('.');
            const last = /** @type {string} */ (keys.pop());
            let into = out;
            for (const key of keys) into = into[key] ??= {};
            into[last] = structuredClone(pageDefaultAt(name, path));
        }
    }
    return out;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Fills defaults into `stored`: for a setting path, its default when `stored` is undefined; for a container path,
 * a deep merge of pageDefaults(path) under `stored`, with stored values winning.
 * @param {string} path
 * @param {unknown} stored
 * @returns {unknown}
 */
export function withPageDefaults(path, stored) {
    const name = settingAtPage(path);
    if (name !== undefined) return stored === undefined ? structuredClone(pageDefaultAt(name, path)) : stored;
    const defaults = pageDefaults(path);
    if (stored !== undefined && !isPlainObject(stored)) return stored;
    if (!Object.keys(defaults).length) return stored;
    /** @type {(under: Record<string, unknown>, over: Record<string, unknown>) => Record<string, unknown>} */
    const merged = (under, over) => {
        const out = { ...under };
        for (const [key, value] of Object.entries(over)) out[key] = isPlainObject(value) && isPlainObject(under[key]) ? merged(/** @type {any} */ (under[key]), value) : value;
        return out;
    };
    return merged(defaults, isPlainObject(stored) ? stored : {});
}
