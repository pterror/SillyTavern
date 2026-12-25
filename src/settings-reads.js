import { readSettingsAtPaths, valuesAtPaths, writeSettingsKeys } from './settings-store.js';
import { settingsDocumentOf } from './settings-documents.js';
import { deviceHeaderOf, sessionHeaderOf } from './request-session.js';
import { userStore } from './user-stores.js';
import { placesFor, pointOfSession } from './settings-places.js';
import { resolveField, singles } from './settings-cascade.js';
import { catalogOf } from './settings-model/settings-compat.js';
import { FULL_RANGE } from '@st/settings/protocol';
import { pagePathsOf, withPageDefaults } from '../public/scripts/setting-schemas.js';
import { connectionFor, koboldApiOf } from './connection.js';
import { cleanStatusUrl, fetchKoboldStatus, koboldCppAt } from './backend-status.js';

/**
 * @typedef {object} SettingsContext
 * @property {bigint | null} [character] the one who speaks
 * @property {import('./held.js').Point | null} [point]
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
 * @param {unknown} value
 * @returns {bigint | null} the entity id it writes in decimal
 */
export const idIn = value => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? BigInt(value) : null);

/**
 * @param {unknown} value
 * @returns {bigint[] | null} the entity ids it lists; null unless it is a list of ids
 */
export function idsIn(value) {
    const ids = Array.isArray(value) ? value.map(idIn) : [null];
    return ids.includes(null) ? null : /** @type {bigint[]} */ (ids);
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
 * Connection resolved for the request's tab and the character whose id is `character`.
 * @param {import('express').Request} request
 * @returns {Promise<import('./connection.js').Connection>}
 */
export async function connectionOfRequest(request) {
    const { directories } = request.user;
    const context = await settingsContextOf(directories, { character: idIn(request.body?.character), request });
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
 * Builds a `SettingsContext`, reading its places.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} names
 * @param {bigint | null} [names.character] the one who speaks
 * @param {import('./held.js').Point | null} [names.point] default: where the tab is
 * @param {bigint | null} [names.world] subject's world (an entry or world) when not the point's
 * @param {{ actsFor: string, device: string | null } | null} [names.tab] `ViewContext` tab
 * @param {{ get(name: string): string | undefined } | null} [names.request] supplies tab and device when `tab` is absent
 * @returns {Promise<SettingsContext>}
 */
export async function settingsContextOf(directories, { character = null, point = null, world = null, tab = null, request = null }) {
    const session = tab?.actsFor ?? (request ? sessionHeaderOf(request) ?? null : null);
    const device = tab?.device ?? (request ? deviceHeaderOf(request) : null);
    const store = await userStore(directories);
    const at = point ?? await pointOfSession(store.chats, session);
    return { character, point: at, places: await placesFor(store, { character, point: at, session, device, world }) };
}

/**
 * `WriteContext` for writes from `tab`: its `actsFor` session, device and actor, and the character who speaks there.
 * @param {{ user: { handle: string }, session: string, actsFor: string, device: string | null }} tab
 * @param {bigint | null} character
 * @returns {import('./settings-document.js').WriteContext}
 */
export function settingsWriteContextOf(tab, character) {
    return {
        character,
        session: tab.actsFor,
        device: tab.device,
        actor: { user: tab.user.handle, session: tab.actsFor },
    };
}

/**
 * `OpenSettingsDocument.state` for the request's tab, device and point; undefined deletes the statement. Returns the
 * new resolution. Before conversion only the user level exists.
 * @param {import('express').Request} request
 * @param {string} name
 * @param {unknown} value
 * @param {{ level?: string, place?: string, character?: bigint | null }} [where]
 * @returns {Promise<import('./settings-documents.js').Answer>}
 */
export async function stateSettingFor(request, name, value, { level, place, character = null } = {}) {
    const { directories } = request.user;
    const document = settingsDocumentOf(directories);
    if (!document) {
        if (level !== undefined && level !== 'user') throw new Error(`no ${level} place for ${name}`);
        await writeSettingsKeys(directories, { [name]: value });
        return { value, level: 'user', from: 'override' };
    }
    const session = sessionHeaderOf(request) ?? null;
    const device = deviceHeaderOf(request);
    const context = await settingsContextOf(directories, { character, request });
    return document.state(context.places ?? [], name, value, {
        level, place, session, device, character,
        actor: { user: request.user.profile.handle, session: session === 'none' ? null : session },
        point: context.point ?? null,
        userAgent: request.get('User-Agent') ?? '',
    });
}
