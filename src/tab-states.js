import { TYPE } from './library-codes.js';
import { basedOn } from './entity-values.js';
import { writeJson } from './json-entities.js';

/**
 * The areas' states for a tab (`@st/server-ui` `SessionStore`): one entity per session, a field per state by its name.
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
 * @param {unknown} value null: none
 */
export const writeTabState = (lib, session, name, value) => writeJson(lib, TYPE.tabState, session, name, value);

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 */
export function deleteTabStates(lib, session) {
    return lib.serialized(TYPE.tabState, session, async () => {
        const entity = await lib.entity(TYPE.tabState, session);
        if (entity) await lib.store.commit([{ kind: 'entityDelete', entity: entity.id }]);
    });
}

/**
 * Gives `to` each state `from` has.
 * @param {LibraryEngine} lib
 * @param {string} from
 * @param {string} to
 */
export async function copyTabStates(lib, from, to) {
    const values = (await lib.entity(TYPE.tabState, from))?.values.filter(v => v.json !== undefined) ?? [];
    if (values.length === 0) return;
    await lib.serialized(TYPE.tabState, to, async () => {
        const entity = await lib.entity(TYPE.tabState, to);
        const id = entity ? entity.id : lib.nextId++;
        /** @type {object[]} */
        const records = entity ? [] : [{ kind: 'entityCreate', entity: id, type: TYPE.tabState, key: to, added: Date.now() }];
        for (const { field, json } of values) records.push({ kind: 'jsonValue', entity: id, field, json });
        await lib.store.commit(basedOn(entity, records));
    });
}
