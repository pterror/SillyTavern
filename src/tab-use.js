import { TYPE } from './library-codes.js';
import { basedOn } from './entity-values.js';

/** The record of the tab session used last: its one entity's key, and the field holding the session. */
export const LAST_USED = Object.freeze({ key: 'last', field: 'session' });

/** How long a use waits to be written, so that a burst of uses is one write. A crash within it loses only that use. */
export const TAB_USE_WRITE_DELAY_MS = 2000;

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {{ session: string, written: string | null, timer: ReturnType<typeof setTimeout> | null, writes: Promise<void> }} Use
 */

/** @type {WeakMap<LibraryEngine, Use>} the latest use of each store's tabs in this process, ahead of its record */
const uses = new WeakMap();

/**
 * Records the tab session as the one used last. Reads in this process see it at once; the record follows within
 * TAB_USE_WRITE_DELAY_MS, or at `flushTabUse`.
 * @param {LibraryEngine} lib
 * @param {string} session
 */
export function useTab(lib, session) {
    const use = uses.get(lib);
    if (!use) {
        uses.set(lib, { session, written: null, timer: schedule(lib), writes: Promise.resolve() });
        return;
    }
    if (use.session === session) return;
    use.session = session;
    use.timer ??= schedule(lib);
}

/** @param {LibraryEngine} lib */
function schedule(lib) {
    const timer = setTimeout(() => void flushTabUse(lib).catch(err => console.error('Recording the tab used last failed:', err)), TAB_USE_WRITE_DELAY_MS);
    timer.unref?.();
    return timer;
}

/**
 * Writes the use `useTab` holds for the store, if it isn't written yet; settles once every write asked for so far has.
 * @param {LibraryEngine} lib
 * @returns {Promise<void>}
 */
export function flushTabUse(lib) {
    const use = uses.get(lib);
    if (!use) return Promise.resolve();
    if (use.timer !== null) clearTimeout(use.timer);
    use.timer = null;
    const session = use.session;
    if (use.written !== session) {
        use.written = session;
        use.writes = use.writes.catch(() => {}).then(() => writeTabUse(lib, session)).catch(err => {
            if (use.written === session) use.written = null;
            throw err;
        });
    }
    return use.writes;
}

/**
 * The tab session used last, as `useTab` last recorded it in this process or, before that, as the store keeps it.
 * @param {LibraryEngine} lib
 * @returns {Promise<string | null>} null when the store keeps no record of use
 */
export async function lastUsedTab(lib) {
    const use = uses.get(lib);
    if (use) return use.session;
    const record = await lib.entity(TYPE.tabUse, LAST_USED.key);
    const json = record?.values.find(v => v.field === LAST_USED.field)?.json;
    return json === undefined ? null : JSON.parse(json);
}

/**
 * @param {LibraryEngine} lib
 * @param {string} session
 */
async function writeTabUse(lib, session) {
    const json = JSON.stringify(session);
    await lib.serialized(TYPE.tabUse, LAST_USED.key, async () => {
        const entity = await lib.entity(TYPE.tabUse, LAST_USED.key);
        if (entity?.values.find(v => v.field === LAST_USED.field)?.json === json) return;
        const id = entity ? entity.id : lib.nextId++;
        /** @type {object[]} */
        const records = entity ? [] : [{ kind: 'entityCreate', entity: id, type: TYPE.tabUse, key: LAST_USED.key, added: Date.now() }];
        records.push({ kind: 'jsonValue', entity: id, field: LAST_USED.field, json });
        await lib.store.commit(basedOn(entity, records));
    });
}
