import { TYPE } from './library-codes.js';
import { basedOn } from './entity-values.js';
import { readJson, writeJson } from './json-entities.js';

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
 * The key of a tab's aside: values of its own kept apart from its states, which are written whole at each change, so a
 * large one written seldom (an image) isn't written again with them. It goes and is copied with them.
 * @param {string} session
 */
const asideOf = session => `${session}\u0000aside`;

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 * @param {string} name
 * @returns {Promise<unknown>} null: none
 */
export const readTabAside = (lib, session, name) => readJson(lib, TYPE.tabState, asideOf(session), name);

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 * @param {string} name
 * @param {unknown} value null: none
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
 * Gives `to` each state `from` has.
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
