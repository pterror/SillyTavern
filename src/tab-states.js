import { TYPE } from './library-codes.js';
import { basedOn } from './entity-values.js';
import { readJson, writeJson } from './json-entities.js';

/**
 * Backing for `@st/server-ui` `SessionStore`: one entity per session, one field per state name.
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 */

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 * @returns {Promise<Record<string, unknown>>}
 */
export async function readTabStates(lib, session) {
    const entity = await lib.entity(TYPE.tabState, session);
    return Object.fromEntries((entity?.values ?? []).flatMap(v => (v.json === undefined ? [] : [[v.field, JSON.parse(v.json)]])));
}

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 * @param {string} name
 * @param {unknown} value null clears
 */
export const writeTabState = (lib, session, name, value) => writeJson(lib, TYPE.tabState, session, name, value);

/**
 * Key of a tab's aside entity. States are rewritten whole on each change, so large, rarely-written values (an image)
 * live here instead. Deleted and copied along with the states.
 * @param {string} session
 */
const asideOf = session => `${session}\u0000aside`;

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 * @param {string} name
 * @returns {Promise<unknown>} null if absent
 */
export const readTabAside = (lib, session, name) => readJson(lib, TYPE.tabState, asideOf(session), name);

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 * @param {string} name
 * @param {unknown} value null clears
 */
export const writeTabAside = (lib, session, name, value) => writeJson(lib, TYPE.tabState, asideOf(session), name, value);

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 */
export async function deleteTabStates(lib, session) {
    for (const key of [session, asideOf(session)]) {
        await lib.serialized(TYPE.tabState, key, async () => {
            const entity = await lib.entity(TYPE.tabState, key);
            if (entity) await lib.store.commit([{ kind: 'entityDelete', entity: entity.id }]);
        });
    }
}

/**
 * @param {LibraryEngine} lib
 * @param {string} from
 * @param {string} to
 */
export async function copyTabStates(lib, from, to) {
    for (const [source, target] of [[from, to], [asideOf(from), asideOf(to)]]) {
        const values = (await lib.entity(TYPE.tabState, source))?.values.filter(v => v.json !== undefined) ?? [];
        if (values.length === 0) continue;
        await lib.serialized(TYPE.tabState, target, async () => {
            const entity = await lib.entity(TYPE.tabState, target);
            const id = entity ? entity.id : lib.nextId++;
            /** @type {object[]} */
            const records = entity ? [] : [{ kind: 'entityCreate', entity: id, type: TYPE.tabState, key: target, added: Date.now() }];
            for (const { field, json } of values) records.push({ kind: 'jsonValue', entity: id, field, json });
            await lib.store.commit(basedOn(entity, records));
        });
    }
}
