import { SERVER_URLS, connectionIdOf } from '../public/scripts/connection-settings.js';
import { DEFAULT_REASONING_SETTINGS } from '../public/scripts/reasoning-defaults.js';
import { getAtPath, hashSettingsKeys, seedKeyHashes } from '../public/scripts/hash-utils.js';
import { THEME_FIELDS } from '../public/scripts/theme-fields.js';
import { pageSettings } from './settings-hash.js';
import { CONNECTION_URL } from '../public/scripts/settings.js';

// `HeldSettings`: settings the page holds outside the settings panel fields, as resolved for its range; what a preset
// switch changes besides the fields.

const TEMPLATE_KINDS = /** @type {const} */ (['instruct', 'context', 'sysprompt', 'reasoning']);
const APIS = /** @type {const} */ (['nai_settings', 'kai_settings']);
/** Chat and text completion objects; their connection settings are reported under `connection` instead. */
const COMPLETIONS = /** @type {const} */ (['oai_settings', 'textgenerationwebui_settings']);

/**
 * Connection setting name for a page path; `SERVER_URLS.*` map to `connection/url`.
 * @param {string} path
 * @returns {string | undefined}
 */
export const connectionAt = path => connectionIdOf(path) ?? (path.startsWith(`${SERVER_URLS}.`) ? CONNECTION_URL.name : undefined);

/**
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
 * Clone of `power_user.<kind>`; reasoning is merged over `DEFAULT_REASONING_SETTINGS`.
 * @param {Record<string, any>} settings
 * @param {'instruct' | 'context' | 'sysprompt' | 'reasoning'} kind
 * @returns {Record<string, any>}
 */
export function templateOf(settings, kind) {
    const stored = settings.power_user?.[kind];
    const values = structuredClone(kind === 'reasoning' ? { ...DEFAULT_REASONING_SETTINGS, ...stored } : stored ?? {});
    return values;
}

/**
 * @param {Record<string, any>} settings resolved for a range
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
    // Hash what a page save is checked against: exclude what the page doesn't save (field-owned settings such as
    // KoboldAI streaming) so a whole-object save isn't refused as a concurrent change.
    const page = pageSettings(settings);
    /** @type {Record<string, number>} */
    const hashes = {};
    for (const path of Object.keys(connection)) seedKeyHashes(hashes, getAtPath(page, path), path);
    for (const kind of TEMPLATE_KINDS) seedKeyHashes(hashes, page.power_user?.[kind], `power_user.${kind}`);
    for (const object of APIS) seedKeyHashes(hashes, page[object], object);
    for (const [object, values] of Object.entries(completions)) for (const key of Object.keys(values)) seedKeyHashes(hashes, page[object]?.[key], `${object}.${key}`);
    for (const field of THEME_FIELDS) seedKeyHashes(hashes, page.power_user?.[field], `power_user.${field}`);
    // A save of a whole completion object (`textgenerationwebui_settings`) is checked against its own hash, which a
    // change to one of its keys also changes; `settingsHashesStored` takes these along with the keys. Only for the
    // completion objects, which `connection` and `completions` hold whole, so a page that took the changed keys holds
    // the object the hash is of.
    for (const path of Object.keys(hashes)) {
        const parts = path.split('.');
        if (!COMPLETIONS.includes(/** @type {any} */ (parts[0]))) continue;
        for (let end = 1; end < parts.length; end++) {
            const ancestor = parts.slice(0, end).join('.');
            if (!(ancestor in hashes)) Object.assign(hashes, hashSettingsKeys(page, [ancestor]));
        }
    }
    return { connection, templates, apis, completions, theme, hashes };
}
