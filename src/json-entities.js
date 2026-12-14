import { basedOn } from './entity-values.js';

const PAGE = 500;

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 */

/**
 * @param {LibraryEngine} lib
 * @param {number} type
 * @param {string} key
 * @param {string} field
 */
export async function readJson(lib, type, key, field) {
    const json = (await lib.entity(type, key))?.values.find(v => v.field === field)?.json;
    return json === undefined ? null : JSON.parse(json);
}

/**
 * @param {LibraryEngine} lib
 * @param {number} type
 * @param {string} key
 * @param {string} field
 * @param {unknown} value
 */
export function writeJson(lib, type, key, field, value) {
    const json = JSON.stringify(value);
    return lib.serialized(type, key, async () => {
        const entity = await lib.entity(type, key);
        if (entity?.values.find(v => v.field === field)?.json === json) return;
        const id = entity ? entity.id : lib.nextId++;
        /** @type {object[]} */
        const records = entity ? [] : [{ kind: 'entityCreate', entity: id, type, key, added: Date.now() }];
        records.push({ kind: 'jsonValue', entity: id, field, json });
        await lib.store.commit(basedOn(entity, records));
    });
}

/**
 * @param {LibraryEngine} lib
 * @param {number} type
 * @returns {Promise<{ id: bigint, key: string }[]>}
 */
export async function entitiesOf(lib, type) {
    const all = [];
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
        all.push(...entities);
        if (!more || entities.length === 0) return all;
        after = entities[entities.length - 1].key;
    }
}
