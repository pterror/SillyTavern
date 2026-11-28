import { readSettingsAtPaths, valuesAtPaths, writeSettingsKeys } from './settings-store.js';
import { settingsDocumentOf } from './settings-documents.js';
import { deviceHeaderOf, sessionHeaderOf } from './request-session.js';
import { requestStore } from './user-stores.js';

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
 * The context settings are read in, with the places of its tab, device and line read.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} names
 * @param {string | null} [names.avatar]
 * @param {string | null} [names.groupId]
 * @param {{ tree: bigint, session?: { reader(): { session: string | null } }, device?: string | null } | null} [names.chat]
 * @param {string | null} [names.nodeId]
 * @param {bigint | null} [names.world] the world of the settings' subject (an entry's or a world's), when not the line's
 * @param {{ session: string, device: string | null } | null} [names.tab] the tab read, when no chat says
 * @param {{ get(name: string): string | undefined } | null} [names.request] the request whose tab and device read, when no chat or tab says
 * @returns {Promise<SettingsContext>}
 */
export async function settingsContextOf(directories, { avatar = null, groupId = null, chat = null, nodeId = null, world = null, tab = null, request = null }) {
    /** @type {SettingsContext} */
    const context = { avatar: avatar || null, groupId: groupId || null, tree: chat ? String(chat.tree) : null, nodeId: nodeId ?? null };
    const document = settingsDocumentOf(directories);
    if (!document) return context;
    const session = chat?.session?.reader().session ?? tab?.session ?? (request ? sessionHeaderOf(request) ?? null : null);
    const device = chat?.device ?? tab?.device ?? (request ? deviceHeaderOf(request) : null);
    return { ...context, places: await document.placesOf({ ...context, session, device, world }) };
}

/**
 * States a setting for a request's tab, device and line: at the level (and place) given, else at the place supplying
 * its value, else where its schema says; undefined takes the statement back. Answers the setting as it now resolves.
 * Settings not yet held as a model have only the user's level, where the value is written.
 * @param {import('express').Request} request
 * @param {string} name
 * @param {unknown} value
 * @param {{ level?: string, place?: string, avatar?: string | null, groupId?: string | null }} [where]
 * @returns {Promise<import('./settings-documents.js').Answer>}
 */
export async function stateSettingFor(request, name, value, { level, place, avatar = null, groupId = null } = {}) {
    const { directories } = request.user;
    const document = settingsDocumentOf(directories);
    if (!document) {
        if (level !== undefined && level !== 'user') throw new Error(`no ${level} place to state ${name} at`);
        await writeSettingsKeys(directories, { [name]: value });
        return { value, level: 'user', from: 'override' };
    }
    const session = sessionHeaderOf(request) ?? null;
    const device = deviceHeaderOf(request);
    const { chats } = await requestStore(request);
    const line = session && session !== 'none' ? await chats.pointer(session) : null;
    const context = await settingsContextOf(directories, { avatar, groupId, request });
    return document.state(context.places ?? [], name, value, {
        level, place, session, device, avatar, groupId,
        actor: { user: request.user.profile.handle, session: session === 'none' ? null : session },
        line,
        userAgent: request.get('User-Agent') ?? '',
    });
}
