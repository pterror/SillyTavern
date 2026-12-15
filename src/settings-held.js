import { SERVER_URLS, connectionIdOf } from '../public/scripts/connection-settings.js';
import { CONTEXT_TEMPLATE_POWER_USER_KEYS } from '../public/scripts/preset-file-keys.js';
import { DEFAULT_REASONING_SETTINGS } from '../public/scripts/reasoning-defaults.js';
import { getAtPath, seedKeyHashes } from '../public/scripts/hash-utils.js';
import { THEME_FIELDS } from '../public/scripts/theme-fields.js';
import { pageSettings } from './settings-hash.js';

// What of the settings the page holds and shows outside the settings panel's fields, which it takes as its range
// resolves them (`HeldSettings` of the settings view): what a preset switched on or off changes besides the fields.

const TEMPLATE_KINDS = /** @type {const} */ (['instruct', 'context', 'sysprompt', 'reasoning']);
const APIS = /** @type {const} */ (['nai_settings', 'kai_settings']);
/** The objects of the chat and text completion settings, whose connection settings are `connection`'s. */
const COMPLETIONS = /** @type {const} */ (['oai_settings', 'textgenerationwebui_settings']);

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
    /** @param {string} object */
    const notConnection = object => Object.fromEntries(Object.entries(settings[object] ?? {})
        .filter(([key]) => connectionAt(`${object}.${key}`) === undefined && `${object}.${key}` !== SERVER_URLS)
        .map(([key, value]) => [key, structuredClone(value)]));
    const completions = /** @type {import('@st/settings/protocol').HeldSettings['completions']} */ (Object.fromEntries(COMPLETIONS.map(object => [object, notConnection(object)])));
    const theme = Object.fromEntries(THEME_FIELDS.map(field => [field, structuredClone(settings.power_user?.[field])]));
    // Hashed as a save from the page is checked against them: without what the page doesn't save (the fields' own
    // settings, such as KoboldAI's streaming), so a save of the whole object isn't refused as changed elsewhere.
    const page = pageSettings(settings);
    /** @type {Record<string, number>} */
    const hashes = {};
    for (const path of Object.keys(connection)) seedKeyHashes(hashes, getAtPath(page, path), path);
    for (const kind of TEMPLATE_KINDS) seedKeyHashes(hashes, page.power_user?.[kind], `power_user.${kind}`);
    for (const key of CONTEXT_TEMPLATE_POWER_USER_KEYS) seedKeyHashes(hashes, page.power_user?.[key], `power_user.${key}`);
    for (const object of APIS) seedKeyHashes(hashes, page[object], object);
    for (const [object, values] of Object.entries(completions)) for (const key of Object.keys(values)) seedKeyHashes(hashes, page[object]?.[key], `${object}.${key}`);
    for (const field of THEME_FIELDS) seedKeyHashes(hashes, page.power_user?.[field], `power_user.${field}`);
    return { connection, templates, apis, completions, theme, hashes };
}
