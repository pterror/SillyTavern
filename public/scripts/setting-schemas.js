import { SETTINGS } from '../../packages/areas/settings/settings-index.js';

// Every setting the app knows, by its name, with its metadata, as packages/areas/settings/settings-index.js lists them
// (docs/design/settings.md, Schemas). Shared: the server reads settings with it, and the page can show the settings a
// predicate matches. A name no entry has is no setting.

/** @typedef {import('../../packages/areas/settings/settings-index.js').SettingData} SettingData */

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

/**
 * A setting's metadata, or undefined for a name that is no setting.
 * @param {string} name
 * @returns {(SettingData & import('../../src/settings-cascade.js').Schema) | undefined}
 */
export function schemaOf(name) {
    return Object.hasOwn(SETTINGS, name) ? /** @type {any} */ (SETTINGS[name]) : undefined;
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
 * A setting's key in one of the page's settings objects (`oai_settings`, `textgenerationwebui_settings`...): its one
 * page path there, or `key`, one of its paths there, for a setting held at several (the connection's model, at one per
 * type). Throws for a setting the object doesn't hold so.
 * @param {import('../../packages/areas/settings/setting.js').SettingDeclaration} declaration
 * @param {string} container
 * @param {string} [key]
 * @returns {string}
 */
export function pageKeyOf(declaration, container, key) {
    const keys = (declaration.schema.page ?? []).filter(path => path.startsWith(`${container}.`)).map(path => path.slice(container.length + 1));
    if (key === undefined ? keys.length !== 1 : !keys.includes(key)) throw new Error(`${declaration.name} has no key ${key ?? ''} in ${container}`);
    return key ?? keys[0];
}

/**
 * The value a path of the page's settings shows when no place states its setting: the setting's default, or the path's
 * own where the setting gives its paths defaults of their own (`pageDefaults`, a connection type's model).
 * @param {SettingData} data
 * @param {string} path
 * @returns {unknown}
 */
function defaultAt(data, path) {
    return data.pageDefaults && Object.hasOwn(data.pageDefaults, path) ? data.pageDefaults[path] : data.default;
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
        for (const path of data.page ?? []) {
            if (!path.startsWith(`${container}.`) || defaultAt(data, path) === undefined) continue;
            const keys = path.slice(container.length + 1).split('.');
            const last = /** @type {string} */ (keys.pop());
            let into = out;
            for (const key of keys) into = into[key] ??= {};
            into[last] = structuredClone(defaultAt(data, path));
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
 * A value at a path of the page's settings with the schema's defaults under it: a setting's default when it is
 * unset, and the defaults of the settings under the path where it holds an object (the stored value wins).
 * @param {string} path
 * @param {unknown} stored
 * @returns {unknown}
 */
export function withPageDefaults(path, stored) {
    const name = settingAtPage(path);
    const data = name === undefined ? undefined : schemaOf(name);
    if (data !== undefined) return stored === undefined ? structuredClone(defaultAt(data, path)) : stored;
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
