import { TYPE } from './library-codes.js';
import { basedOn } from './entity-values.js';
import { newSessionKey } from './chat-engine.js';
import { copyTabStatements } from './settings-places.js';

/** The record of the tab session used last: its one entity's key, and the field holding the session. */
export const LAST_USED = Object.freeze({ key: 'last', field: 'session' });
const PAGE = 500;

/**
 * @typedef {import('./settings-places.js').Stores} Stores
 * @typedef {{ length: number, cursor: number }} Position
 */

/**
 * The tab session whose state a tab with none starts from: the one used last (started, or stating a setting at its
 * tab), else, in a store that has no such record yet, the newest tab that states anything.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @returns {Promise<string | null>}
 */
export async function startSource(lib) {
    const record = await lib.entity(TYPE.tabUse, LAST_USED.key);
    const json = record?.values.find(v => v.field === LAST_USED.field)?.json;
    if (json !== undefined) return JSON.parse(json);
    /** @type {string | null} */
    let newest = null;
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(TYPE.tabView, after, PAGE);
        if (entities.length === 0) break;
        newest = entities[entities.length - 1].key;
        if (!more) break;
        after = newest;
    }
    return newest;
}

/**
 * Records the tab session as the one used last.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} session
 */
export async function markTabUsed(lib, session) {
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

/**
 * Starts a page of a tab. A tab that has a session keeps it; one whose tab states nothing takes the statements of the
 * start source's. A new tab, or one that leaves a session another tab holds (`from`), gets a session of its own that
 * starts as the start source's: its history, at `position` when the source is `from`, else at the source's own place,
 * and its tab's statements. Either way the tab becomes the one used last.
 * @param {Stores} stores
 * @param {object} p
 * @param {string} p.user
 * @param {string | null} p.session the tab's session; null for a tab that needs one
 * @param {string | null} [p.from] the session a tab that needs one is leaving
 * @param {Position | null} [p.position] the tab's place in `from`'s history
 * @returns {Promise<{ session: string, position: Position | null }>}
 */
export async function startTab(stores, { user, session, from = null, position = null }) {
    const { lib, chats } = stores;
    const source = await startSource(lib);
    let started = session;
    if (started === null) {
        const at = source !== null && source === from && position ? position : { length: 0, cursor: 0 };
        const forked = source === null ? null : await chats.forkSession({ from: source, ...at, user });
        started = forked?.ok ? forked.session : newSessionKey();
    }
    if (source !== null && source !== started) await copyTabStatements(stores, source, started, { user, session: started });
    await markTabUsed(lib, started);
    return { session: started, position: await chats.sessionPosition(started) };
}
