import { TYPE } from './library-codes.js';
import { entitiesOf, readJson, writeJson } from './json-entities.js';

/** Field holding `{ pinned }` on the pin entity, keyed by the message's node id. */
const PIN_FIELD = 'pin';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {{ nodeId: string, pinned: number }} Pin `pinned`: epoch ms
 */

/**
 * Newest first.
 * @param {LibraryEngine} lib
 * @returns {Promise<Pin[]>}
 */
export async function pins(lib) {
    const ids = (await entitiesOf(lib, TYPE.pin)).map(e => e.id);
    const entities = ids.length ? await lib.entities(ids) : [];
    return entities.flatMap(entity => {
        const json = entity?.values.find(v => v.field === PIN_FIELD)?.json;
        return entity && json !== undefined ? [{ nodeId: entity.key, pinned: JSON.parse(json).pinned }] : [];
    }).sort((a, b) => b.pinned - a.pinned);
}

/**
 * Re-pinning keeps the original `pinned` time.
 * @param {LibraryEngine} lib
 * @param {string} nodeId
 */
export async function pin(lib, nodeId) {
    if (await readJson(lib, TYPE.pin, nodeId, PIN_FIELD) === null) await writeJson(lib, TYPE.pin, nodeId, PIN_FIELD, { pinned: Date.now() });
}

/**
 * @param {LibraryEngine} lib
 * @param {string} nodeId
 */
export function unpin(lib, nodeId) {
    return lib.serialized(TYPE.pin, nodeId, async () => {
        const entity = await lib.entity(TYPE.pin, nodeId);
        if (entity) await lib.store.commit([{ kind: 'entityDelete', entity: entity.id }]);
    });
}
