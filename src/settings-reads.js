import { readSettingsAtPaths, valuesAtPaths } from './settings-store.js';
import { settingsDocumentOf } from './settings-documents.js';
import { deviceHeaderOf, sessionHeaderOf } from './request-session.js';

/**
 * @typedef {object} SettingsContext
 * @property {string | null} [avatar]
 * @property {string | null} [groupId]
 * @property {string | null} [tree]
 * @property {string | null} [nodeId]
 * @property {import('./settings-cascade.js').Place[]} [places] every place read besides the user's
 */

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @param {string[]} paths
 * @returns {Record<string, any>} each path's value keyed by the path as given: `'a.b'` is read as `result['a.b']`, not `result.a.b`
 */
export function readSettingsFor(directories, context, paths) {
    const document = settingsDocumentOf(directories);
    if (!document) return readSettingsAtPaths(directories, paths);
    return valuesAtPaths(document.settingsFor(context), paths);
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string[]} paths
 * @returns {Record<string, any>} each path's value keyed by the path as given: `'a.b'` is read as `result['a.b']`, not `result.a.b`
 */
export function readUserSettings(directories, paths) {
    const document = settingsDocumentOf(directories);
    if (!document) return readSettingsAtPaths(directories, paths);
    return valuesAtPaths(document.settingsFor({}), paths);
}

/**
 * The context settings are read in, with the places of its tab, device and line read.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} names
 * @param {string | null} [names.avatar]
 * @param {string | null} [names.groupId]
 * @param {{ tree: bigint, session?: { reader(): { session: string | null } }, device?: string | null } | null} [names.chat]
 * @param {string | null} [names.nodeId]
 * @param {{ get(name: string): string | undefined } | null} [names.request] the request whose tab and device read, when no chat says
 * @returns {Promise<SettingsContext>}
 */
export async function settingsContextOf(directories, { avatar = null, groupId = null, chat = null, nodeId = null, request = null }) {
    /** @type {SettingsContext} */
    const context = { avatar: avatar || null, groupId: groupId || null, tree: chat ? String(chat.tree) : null, nodeId: nodeId ?? null };
    const document = settingsDocumentOf(directories);
    if (!document) return context;
    const session = chat?.session?.reader().session ?? (request ? sessionHeaderOf(request) ?? null : null);
    const device = chat?.device ?? (request ? deviceHeaderOf(request) : null);
    return { ...context, places: await document.placesOf({ ...context, session, device }) };
}
