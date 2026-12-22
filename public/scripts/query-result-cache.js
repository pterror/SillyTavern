import { localforage } from '../lib.js';

const BUDGET = 4 * 1024 * 1024;
const INDEX_KEY = '__index__';

/**
 * The shape and meaning of a stored record: the query reply's format as the repository decodes it. Bump it whenever
 * either changes (a field added, dropped or reinterpreted, rows or cursors counted differently), so a record written
 * under an earlier format reads as absent instead of rendering in the old shape until the library's version token
 * changes. Records from before stamping carry no format, which never matches.
 * 2: a folder's list carries `folder` and no leading back row.
 */
export const QUERY_CACHE_FORMAT = 2;

/**
 * @typedef {object} QueryCacheEntry
 * @property {object[]} hashRows
 * @property {string} token
 * @property {number} seq
 * @property {number|string} [total]
 * @property {number|string} [hidden]
 * @property {string} [cursor]
 * @property {object[]} [favHashRows]
 * @property {import('./query-hashes-binary.js').LeadRow[]} [leadRows]
 * @property {import('./query-hashes-binary.js').ShownFolder} [folder]
 * @property {number} [format] {@link QUERY_CACHE_FORMAT} when written; this module stamps it
 */

/**
 * @typedef {object} QueryCursorEntry
 * @property {string} cursor
 * @property {number} [format]
 */

/**
 * @param {unknown} record
 * @returns {Partial<QueryCacheEntry> | null} the record, or null when it is absent or of another format
 */
function current(record) {
    return record && typeof record === 'object' && /** @type {{ format?: unknown }} */ (record).format === QUERY_CACHE_FORMAT
        ? /** @type {Partial<QueryCacheEntry>} */ (record)
        : null;
}

/** @typedef {Record<string, { size: number, used: number, pins: string[] }>} QueryCacheIndex */

/** @type {Map<string, LocalForage>} */
const storesByHandle = new Map();

let currentHandle = '';

/** @param {string} handle */
export function setQueryCacheUser(handle) {
    currentHandle = handle;
}

function getStore() {
    const handle = currentHandle;
    let store = storesByHandle.get(handle);
    if (!store) {
        store = localforage.createInstance({ name: `SillyTavern_QueryCache_${handle}` });
        storesByHandle.set(handle, store);
    }
    return store;
}

let queue = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T>} job
 * @returns {Promise<T>}
 */
function serialized(job) {
    const run = queue.then(job, job);
    queue = run.then(() => {}, () => {});
    return run;
}

/** @returns {Promise<QueryCacheIndex>} */
async function readIndex() {
    const index = await getStore().getItem(INDEX_KEY);
    return index && typeof index === 'object' ? /** @type {QueryCacheIndex} */ (index) : {};
}

/**
 * @param {string} key
 * @returns {Promise<QueryCacheEntry | null>}
 */
export async function readQueryCache(key) {
    try {
        const entry = /** @type {QueryCacheEntry | null} */ (current(await getStore().getItem(key)));
        if (!entry || !Array.isArray(entry.hashRows) || typeof entry.token !== 'string') return null;
        void serialized(async () => {
            const index = await readIndex();
            if (!index[key]) return;
            index[key].used = Date.now();
            await getStore().setItem(INDEX_KEY, index);
        }).catch(() => {});
        return entry;
    } catch (error) {
        console.warn('[query-cache] read failed:', error);
        return null;
    }
}

/**
 * @param {string} key
 * @param {QueryCacheEntry} entry
 */
export async function writeQueryCache(key, entry) {
    entry = { ...entry, format: QUERY_CACHE_FORMAT };
    const size = JSON.stringify(entry).length;
    if (size > BUDGET) return;
    await serialized(async () => {
        const store = getStore();
        const index = await readIndex();
        await store.setItem(key, entry);
        index[key] = { size, used: Date.now(), pins: index[key]?.pins ?? [] };
        await evict(index);
        await store.setItem(INDEX_KEY, index);
    }).catch(error => console.warn('[query-cache] write failed:', error));
}

/**
 * @param {QueryCacheIndex} index
 */
async function evict(index) {
    let total = Object.values(index).reduce((sum, item) => sum + item.size, 0);
    if (total <= BUDGET) return;
    const unpinned = Object.entries(index).filter(([, item]) => item.pins.length === 0).sort((a, b) => a[1].used - b[1].used);
    for (const [key, item] of unpinned) {
        if (total <= BUDGET) break;
        await getStore().removeItem(key);
        delete index[key];
        total -= item.size;
    }
}

/**
 * @param {string} key
 * @returns {Promise<string | null>}
 */
export async function readQueryCursor(key) {
    try {
        return await serialized(async () => {
            const entry = current(await getStore().getItem(key));
            return entry && typeof entry.cursor === 'string' ? entry.cursor : null;
        });
    } catch (error) {
        console.warn('[query-cache] cursor read failed:', error);
        return null;
    }
}

/**
 * @param {string} key
 * @param {string | undefined} cursor
 */
export async function writeQueryCursor(key, cursor) {
    await serialized(async () => {
        const store = getStore();
        const entry = current(await store.getItem(key));
        if ((entry?.cursor ?? undefined) === cursor) return;
        const index = await readIndex();
        const page = entry && Array.isArray(entry.hashRows);
        /** @type {Partial<QueryCacheEntry> | null} */
        let next = page ? { ...entry } : null;
        if (next && cursor === undefined) delete next.cursor;
        else if (next) next.cursor = cursor;
        else if (cursor !== undefined) next = { cursor, format: QUERY_CACHE_FORMAT };
        const pins = index[key]?.pins ?? [];
        if (next) {
            await store.setItem(key, next);
            index[key] = { size: JSON.stringify(next).length, used: Date.now(), pins };
            await evict(index);
        } else {
            await store.removeItem(key);
            if (pins.length > 0) index[key] = { size: 0, used: Date.now(), pins };
            else delete index[key];
        }
        await store.setItem(INDEX_KEY, index);
    }).catch(error => console.warn('[query-cache] cursor write failed:', error));
}

/**
 * @param {string} owner
 * @param {string[]} keys
 */
export async function pinQueryCache(owner, keys) {
    const pinKeys = new Set(keys);
    await serialized(async () => {
        const index = await readIndex();
        let changed = false;
        for (const [key, item] of Object.entries(index)) {
            const has = item.pins.includes(owner);
            if (has && !pinKeys.has(key)) {
                item.pins = item.pins.filter(pin => pin !== owner);
                if (item.size === 0 && item.pins.length === 0) delete index[key];
                changed = true;
            } else if (!has && pinKeys.has(key)) {
                item.pins = [...item.pins, owner];
                changed = true;
            }
        }
        for (const key of pinKeys) {
            if (index[key]) continue;
            index[key] = { size: 0, used: Date.now(), pins: [owner] };
            changed = true;
        }
        if (changed) {
            await evict(index);
            await getStore().setItem(INDEX_KEY, index);
        }
    }).catch(error => console.warn('[query-cache] pin failed:', error));
}

/**
 * @param {string} owner
 * @returns {Promise<string[]>}
 */
export async function pinnedQueryCacheKeys(owner) {
    try {
        const index = await readIndex();
        return Object.entries(index).filter(([, item]) => item.pins.includes(owner)).map(([key]) => key);
    } catch {
        return [];
    }
}
