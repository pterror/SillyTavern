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
 * @property {import('./settings-cascade.js').Place[]} [places] all non-user places
 */

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @param {string[]} paths
 * @returns {Record<string, any>} keyed by the literal path: `result['a.b']`, not `result.a.b`
 */
export function readSettingsFor(directories, context, paths) {
    const document = settingsDocumentOf(directories);
    if (!document) {
        // Stored values only; defaults come from the schema, as in a document view.
        const stored = readSettingsAtPaths(directories, paths);
        return Object.fromEntries(paths.map(path => [path, withPageDefaults(path, stored[path])]));
    }
    return valuesAtPaths(document.settingsFor(context), paths);
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @param {string[]} names
 * @returns {Record<string, import('./settings-documents.js').Answer>}
 */
export function resolveSettingsFor(directories, context, names) {
    const document = settingsDocumentOf(directories);
    if (document) return document.resolve(context.places ?? [], names);
    // Before conversion to the model, settings are upstream-shaped at their page paths.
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
 * Resolved `connection/secret` for the context, or null.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {SettingsContext} context
 * @returns {string | null}
 */
export function chosenSecretFor(directories, context) {
    return connectionFor(directories, context).secret;
}

/**
 * Connection resolved for the request's tab and the character or group in `avatar_url`/`group_id`.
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
 * Connection for `context`, probing the KoboldAI server's flavor first if it wasn't reached since startup (KoboldCpp
 * counts as text completion, which changes the connection).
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
 * `presetsGiving` for the context; [] before conversion to the model.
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
 * Builds a `SettingsContext`, reading the tab, device and line places.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} names
 * @param {string | null} [names.avatar]
 * @param {string | null} [names.groupId]
 * @param {{ tree: bigint, session?: { reader(): { session: string | null } }, device?: string | null } | null} [names.chat]
 * @param {string | null} [names.nodeId]
 * @param {bigint | null} [names.world] subject's world (an entry or world) when not the line's
 * @param {{ actsFor: string, device: string | null } | null} [names.tab] `ViewContext` tab, used when `chat` is absent
 * @param {{ get(name: string): string | undefined } | null} [names.request] supplies tab and device when `chat` and `tab` are absent
 * @returns {Promise<SettingsContext>}
 */
export async function settingsContextOf(directories, { avatar = null, groupId = null, chat = null, nodeId = null, world = null, tab = null, request = null }) {
    /** @type {SettingsContext} */
    const context = { avatar: avatar || null, groupId: groupId || null, tree: chat ? String(chat.tree) : null, nodeId: nodeId ?? null };
    const document = settingsDocumentOf(directories);
    const session = chat?.session?.reader().session ?? tab?.actsFor ?? (request ? sessionHeaderOf(request) ?? null : null);
    const device = chat?.device ?? tab?.device ?? (request ? deviceHeaderOf(request) : null);
    const where = { ...context, session, device, world };
    // Before conversion there are no character levels; other places come from the library.
    const places = document ? await document.placesOf(where) : await placesFor(await userStore(directories), { statements: {} }, where);
    return { ...context, places };
}

/**
 * `WriteContext` for writes from `tab`: its `actsFor` session (line and places), device, chat owner and actor.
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
 * `OpenSettingsDocument.state` for the request's tab, device and line; undefined deletes the statement. Returns the
 * new resolution. Before conversion only the user level exists.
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
        if (level !== undefined && level !== 'user') throw new Error(`no ${level} place for ${name}`);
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
