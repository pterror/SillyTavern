import { SETTINGS } from '../../packages/features/settings/settings-index.js';
import { PAGE_PATHS } from './upstream-paths.js';
import { STRICT } from './settings-strictness.js';

// With STRICT (settings-strictness.js), page settings objects and resolved settings throw on any get or set of an
// undeclared key, so a misspelled setting name fails at the read instead of yielding undefined. Symbols,
// Object.prototype keys and PROBES are always allowed, since serializing, awaiting and inspecting read them.

const ALL_PAGE_PATHS = Object.values(PAGE_PATHS).flat();

/** Read by JSON.stringify (`toJSON`) and await (`then`) on any object. */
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
        if (!always(key) && !declared(/** @type {string} */ (key))) throw new Error(`${what}: undeclared setting ${String(key)}`);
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
 * Wraps a page settings object (`power_user`, `oai_settings`, ...) when STRICT. A key is declared if some setting's
 * page path equals `container.key` or lies under it.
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
        if (!known.has(key)) known.set(key, ALL_PAGE_PATHS.some(path => path === `${container}.${key}` || path.startsWith(`${container}.${key}.`)));
        return /** @type {boolean} */ (known.get(key));
    };
    return strict(object, declared, container);
}

/**
 * Wraps resolved settings keyed by setting name when STRICT; a key is declared if SETTINGS has it.
 * @template {object} T
 * @param {T} values
 * @returns {T}
 */
export const strictByName = values => (STRICT ? strict(values, key => Object.hasOwn(SETTINGS, key), 'resolved settings') : values);
