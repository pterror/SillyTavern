import { readSettingsAtPaths, valuesAtPaths, writeSettingsKeys } from './settings-store.js';
import { settingsDocumentOf } from './settings-documents.js';
import { deviceHeaderOf, sessionHeaderOf } from './request-session.js';
import { requestStore, userStore } from './user-stores.js';
import { placesFor } from './settings-places.js';
import { resolveField, singles } from './settings-cascade.js';
import { catalogOf } from './settings-model/settings-compat.js';
import { FULL_RANGE } from '@st/settings/protocol';
import { pagePathsOf, withPageDefaults } from '../public/scripts/setting-schemas.js';
import { connectionFor, koboldApiOf } from './connection.js';
import { cleanStatusUrl, fetchKoboldStatus, koboldCppAt } from './backend-status.js';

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
    if (!document) {
        // Stored values only: the defaults come from the settings' schema, as a document's view has them.
        const stored = readSettingsAtPaths(directories, paths);
        return Object.fromEntries(paths.map(path => [path, withPageDefaults(path, stored[path])]));
    }
    return valuesAtPaths(document.settingsFor(context), paths);
}

/**
 * The settings named, as they resolve at the context's places and the user's, with where each came from.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @param {string[]} names
 * @returns {Record<string, import('./settings-documents.js').Answer>}
 */
export function resolveSettingsFor(directories, context, names) {
    const document = settingsDocumentOf(directories);
    if (document) return document.resolve(context.places ?? [], names);
    // Settings not yet held as a model are upstream's, at the page's paths.
    const pathOf = (/** @type {string} */ name) => pagePathsOf(name)[0] ?? name;
    const stored = readSettingsAtPaths(directories, names.map(pathOf));
    const user = { level: 'user', statements: singles(Object.fromEntries(names.map(name => [name, stored[pathOf(name)]]))) };
    const places = [...context.places ?? [], user];
    const catalog = catalogOf(() => undefined);
    return Object.fromEntries(names.map(name => {
        const r = resolveField(places, name, catalog);
        return [name, { value: r.value, level: r.level, from: r.from, ...(r.place === undefined ? {} : { place: r.place }) }];
    }));
}

/**
 * The stored secret a connection's settings choose (`connection/secret`) as they resolve in the context, or null.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @returns {string | null}
 */
export function chosenSecretFor(directories, context) {
    return connectionFor(directories, context).secret;
}

/**
 * The connection a page's request is about: as the settings resolve for its tab and the character or group it names
 * (`avatar_url`, `group_id`).
 * @param {import('express').Request} request
 * @returns {Promise<import('./connection.js').Connection>}
 */
export async function connectionOfRequest(request) {
    const { directories } = request.user;
    const text = (/** @type {unknown} */ value) => (typeof value === 'string' && value !== '' ? value : null);
    const context = await settingsContextOf(directories, { avatar: text(request.body?.avatar_url), groupId: text(request.body?.group_id), request });
    return reachedConnectionFor(directories, context);
}

/**
 * The connection for a context, its KoboldAI server asked which it is when it wasn't reached since this server
 * started: KoboldCpp is a text completion server, which the connection depends on.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @returns {Promise<import('./connection.js').Connection>}
 */
export async function reachedConnectionFor(directories, context) {
    const connection = connectionFor(directories, context);
    if (connection.type !== 'kobold' || connection.url === '' || koboldCppAt(connection.url) !== undefined) return connection;
    await fetchKoboldStatus(cleanStatusUrl('kobold', koboldApiOf(connection)));
    return connectionFor(directories, context);
}

/**
 * The names of the presets read for the context, closest first, that give a value at or under any of the page's paths,
 * but for those at or under `except`; none before the settings are a model.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @param {string[]} paths
 * @param {string[]} [except]
 * @returns {string[]}
 */
export function presetsGivingFor(directories, context, paths, except = []) {
    const document = settingsDocumentOf(directories);
    return document ? document.presetsGiving(context, FULL_RANGE, paths, except) : [];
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
 * @param {{ actsFor: string, device: string | null } | null} [names.tab] the tab read (`ViewContext`), when no chat says
 * @param {{ get(name: string): string | undefined } | null} [names.request] the request whose tab and device read, when no chat or tab says
 * @returns {Promise<SettingsContext>}
 */
export async function settingsContextOf(directories, { avatar = null, groupId = null, chat = null, nodeId = null, world = null, tab = null, request = null }) {
    /** @type {SettingsContext} */
    const context = { avatar: avatar || null, groupId: groupId || null, tree: chat ? String(chat.tree) : null, nodeId: nodeId ?? null };
    const document = settingsDocumentOf(directories);
    const session = chat?.session?.reader().session ?? tab?.actsFor ?? (request ? sessionHeaderOf(request) ?? null : null);
    const device = chat?.device ?? tab?.device ?? (request ? deviceHeaderOf(request) : null);
    const where = { ...context, session, device, world };
    // Settings not yet held as a model have no character levels; the other places are the library's.
    const places = document ? await document.placesOf(where) : await placesFor(await userStore(directories), { statements: {} }, where);
    return { ...context, places };
}

/**
 * What a tab's settings writes are made for: the tab it acts for (whose line and places they are stated at), its
 * device, its chat's owner, and who makes them.
 * @param {{ user: { handle: string }, session: string, actsFor: string, device: string | null }} tab
 * @param {import('@st/protocol').ChatOwner | null} owner
 * @returns {import('./settings-document.js').WriteContext}
 */
export function settingsWriteContextOf(tab, owner) {
    return {
        avatar: owner && 'avatar' in owner ? owner.avatar : null,
        groupId: owner && 'group' in owner ? owner.group : null,
        session: tab.actsFor,
        device: tab.device,
        actor: { user: tab.user.handle, session: tab.session },
    };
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
