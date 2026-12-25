import { TYPE } from './library-codes.js';
import { entitiesOf, readJson, writeJson } from './json-entities.js';

/** Field holding `{ pinned }` on the pin entity, keyed by the message's node id, or by `startPin`. */
const PIN_FIELD = 'pin';

const START = 'start:';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {{ nodeId: string, pinned: number }} Pin `nodeId`: a message's, or a `startPin`; `pinned`: epoch ms
 */

/** The key of a pin to a start. @param {string} history */
export const startPin = (history) => `${START}${history}`;

/**
 * @param {string} nodeId a pin's
 * @returns {bigint | null} the history whose start it is at; null for a message
 */
export const startPinned = (nodeId) => (nodeId.startsWith(START) ? BigInt(nodeId.slice(START.length)) : null);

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
 * @param {Record<string, string>} moved node ids, to what the messages have instead
 */
export async function movePins(lib, moved) {
    for (const { nodeId, pinned } of await pins(lib)) {
        if (!(nodeId in moved)) continue;
        await writeJson(lib, TYPE.pin, moved[nodeId], PIN_FIELD, { pinned });
        await unpin(lib, nodeId);
    }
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
