import { TYPE } from './library-codes.js';
import { entitiesOf, readJson, writeJson } from './json-entities.js';

/** The field holding a pin's `{ owner, pinned }`, on its entity keyed by the pinned message's node id. */
const PIN_FIELD = 'pin';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {import('@st/protocol').ChatOwner} ChatOwner
 * @typedef {{ nodeId: string, owner: ChatOwner, pinned: number }} Pin `pinned`: when, in ms since the epoch
 */

/**
 * The account's pins, the latest pinned first.
 * @param {LibraryEngine} lib
 * @returns {Promise<Pin[]>}
 */
export async function pins(lib) {
    const entities = await lib.entities((await entitiesOf(lib, TYPE.pin)).map(e => e.id));
    /** @type {Pin[]} */
    const all = [];
    for (const entity of entities) {
        const json = entity?.values.find(v => v.field === PIN_FIELD)?.json;
        if (!entity || json === undefined) continue;
        const { owner, pinned } = JSON.parse(json);
        all.push({ nodeId: entity.key, owner, pinned });
    }
    return all.sort((a, b) => b.pinned - a.pinned);
}

/**
 * Pins a message; one pinned already keeps when it was.
 * @param {LibraryEngine} lib
 * @param {string} nodeId
 * @param {ChatOwner} owner
 */
export async function pin(lib, nodeId, owner) {
    const before = await readJson(lib, TYPE.pin, nodeId, PIN_FIELD);
    await writeJson(lib, TYPE.pin, nodeId, PIN_FIELD, { owner, pinned: before?.pinned ?? Date.now() });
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
