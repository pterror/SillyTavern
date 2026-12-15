import { SETTINGS } from '../../packages/areas/settings/settings-index.js';
import { STRICT } from './settings-strictness.js';

// While settings are strict (settings-strictness.js), the page's settings objects and the server's resolved settings
// throw on reading or writing a key no declaration has, so a setting read under a wrong or forgotten name fails where
// it is read instead of reading undefined. Allowed besides: symbols and what every object has (`toJSON`, `then`,
// `constructor`...), which serializing, awaiting and inspecting read.

const PAGE_PATHS = Object.values(SETTINGS).flatMap(schema => schema.page ?? []);

/** Keys asked of any object by what serializes it (`toJSON`) or awaits it (`then`). */
const PROBES = new Set(['toJSON', 'then']);

/**
 * @param {string | symbol} key
 */
const always = key => typeof key === 'symbol' || key in Object.prototype || PROBES.has(key);

/**
 * @template {object} T
 * @param {T} object
 * @param {(key: string) => boolean} declared
 * @param {string} what
 * @returns {T}
 */
function strict(object, declared, what) {
    const check = (/** @type {string | symbol} */ key) => {
        if (!always(key) && !declared(/** @type {string} */ (key))) throw new Error(`${what}: ${String(key)} is no declared setting.`);
    };
    return new Proxy(object, {
        get(target, key, receiver) {
            check(key);
            return Reflect.get(target, key, receiver);
        },
        set(target, key, value, receiver) {
            check(key);
            return Reflect.set(target, key, value, receiver);
        },
    });
}

/**
 * One of the page's settings objects (`power_user`, `oai_settings`...), strict while settings are: a key is declared
 * where a declaration's page path is the key's path or one under it.
 * @template {object} T
 * @param {string} container
 * @param {T} object
 * @returns {T}
 */
export function strictContainer(container, object) {
    if (!STRICT) return object;
    /** @type {Map<string, boolean>} */
    const known = new Map();
    const declared = (/** @type {string} */ key) => {
        if (!known.has(key)) known.set(key, PAGE_PATHS.some(path => path === `${container}.${key}` || path.startsWith(`${container}.${key}.`)));
        return /** @type {boolean} */ (known.get(key));
    };
    return strict(object, declared, container);
}

/**
 * Settings by name, as they resolve, strict while settings are: a key is declared where it is a setting's name.
 * @template {object} T
 * @param {T} values
 * @returns {T}
 */
export const strictByName = values => (STRICT ? strict(values, key => Object.hasOwn(SETTINGS, key), 'resolved settings') : values);
