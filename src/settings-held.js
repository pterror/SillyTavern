import { SERVER_URLS, connectionIdOf } from '../public/scripts/connection-settings.js';
import { CONTEXT_TEMPLATE_POWER_USER_KEYS } from '../public/scripts/preset-file-keys.js';
import { DEFAULT_REASONING_SETTINGS } from '../public/scripts/reasoning-defaults.js';
import { seedKeyHashes } from '../public/scripts/hash-utils.js';

// What of the settings the page holds that no field of the settings panel shows, which it takes as its range resolves
// them (`HeldSettings` of the settings view).

const TEMPLATE_KINDS = /** @type {const} */ (['instruct', 'context', 'sysprompt', 'reasoning']);
const APIS = /** @type {const} */ (['nai_settings', 'kai_settings']);

/**
 * The setting a path of the connection holds: a backend's server is `connection/text/url`, the backend in use's.
 * @param {string} path
 * @returns {string | undefined}
 */
export const connectionAt = path => connectionIdOf(path) ?? (path.startsWith(`${SERVER_URLS}.`) ? 'connection/text/url' : undefined);

/**
 * The connection settings among settings, by their paths.
 * @param {Record<string, any>} settings
 * @returns {Record<string, unknown>}
 */
function connectionIn(settings) {
    /** @type {Record<string, unknown>} */
    const found = {};
    const visit = (/** @type {unknown} */ value, /** @type {string} */ path, /** @type {number} */ depth) => {
        if (path !== '' && connectionAt(path) !== undefined) found[path] = value;
        else if (depth < 3 && value && typeof value === 'object' && !Array.isArray(value)) {
            for (const [key, inner] of Object.entries(value)) visit(inner, path === '' ? key : `${path}.${key}`, depth + 1);
        }
    };
    visit(settings, '', 0);
    return found;
}

/**
 * A template's values: `power_user.<kind>`, a reasoning template's over its defaults, a context template's with its
 * settings kept on `power_user`.
 * @param {Record<string, any>} settings
 * @param {'instruct' | 'context' | 'sysprompt' | 'reasoning'} kind
 * @returns {Record<string, any>}
 */
export function templateOf(settings, kind) {
    const stored = settings.power_user?.[kind];
    const values = structuredClone(kind === 'reasoning' ? { ...DEFAULT_REASONING_SETTINGS, ...stored } : stored ?? {});
    if (kind === 'context') for (const key of CONTEXT_TEMPLATE_POWER_USER_KEYS) values[key] = structuredClone(settings.power_user?.[key]);
    return values;
}

/**
 * @param {Record<string, any>} settings as a range resolves them
 * @returns {import('@st/settings/protocol').HeldSettings}
 */
export function heldOf(settings) {
    const connection = structuredClone(connectionIn(settings));
    const templates = /** @type {import('@st/settings/protocol').HeldSettings['templates']} */ (Object.fromEntries(TEMPLATE_KINDS.map(kind => [kind, templateOf(settings, kind)])));
    const apis = /** @type {import('@st/settings/protocol').HeldSettings['apis']} */ (Object.fromEntries(APIS.map(object => [object, structuredClone(settings[object] ?? {})])));
    /** @type {Record<string, number>} */
    const hashes = {};
    for (const [path, value] of Object.entries(connection)) seedKeyHashes(hashes, value, path);
    for (const kind of TEMPLATE_KINDS) seedKeyHashes(hashes, settings.power_user?.[kind], `power_user.${kind}`);
    for (const key of CONTEXT_TEMPLATE_POWER_USER_KEYS) seedKeyHashes(hashes, settings.power_user?.[key], `power_user.${key}`);
    for (const object of APIS) seedKeyHashes(hashes, settings[object], object);
    return { connection, templates, apis, hashes };
}
