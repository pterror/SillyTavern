import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A store's reads go through snapshots: every read a reading makes of one store, however many and whatever is awaited
 * between them, sees the state of the store when its first one ran. A write made within a reading (or within one
 * inside it) moves it on: its reads after the write settles see a state that includes the write. A read outside any
 * reading sees the state when it runs.
 */

/**
 * @typedef {{ snapshot: any, facts: Map<unknown, unknown> }} Held
 * @typedef {{ meets: (changes: unknown) => boolean }} Visited what reads depended on: `meets` says whether a store's
 *   change, as its `watch` gives it, changed any of it
 * @typedef {{ parent: Reading | null, held: Map<object, Held>, visits: Set<Visited>, ended: boolean }} Reading
 */

/** @type {AsyncLocalStorage<Reading>} */
const current = new AsyncLocalStorage();

/** @type {WeakMap<object, object>} the native store behind each store this module hands out */
const nativeOf = new WeakMap();

/** @type {WeakMap<object, Map<unknown, () => unknown>>} */
const factsOf = new WeakMap();

/**
 * @returns {Reading | null}
 */
function active() {
    const r = current.getStore();
    return r && !r.ended ? r : null;
}

/**
 * @param {Reading} r
 */
function end(r) {
    r.ended = true;
    for (const { snapshot } of r.held.values()) snapshot.release();
    r.held.clear();
}

/**
 * Runs `read` as one reading, which ends when it settles.
 * @template T
 * @param {() => Promise<T> | T} read
 * @returns {Promise<T>}
 */
export async function reading(read) {
    const r = { parent: current.getStore() ?? null, held: new Map(), visits: new Set(), ended: false };
    try {
        return await current.run(r, read);
    } finally {
        end(r);
    }
}

/**
 * A reading whose end is not one call's: `run` enters it and `end` ends it, after which reads in it see the state when
 * each runs. `visited`: what it and the readings within it have read, up to now and as they read on.
 * @returns {{ run: <T>(fn: () => T) => T, end: () => void, visited: () => Visited }}
 */
export function openReading() {
    /** @type {Reading} */
    const r = { parent: current.getStore() ?? null, held: new Map(), visits: new Set(), ended: false };
    const visited = { meets: (/** @type {unknown} */ changes) => [...r.visits].some(v => v.meets(changes)) };
    return { run: fn => current.run(r, fn), end: () => end(r), visited: () => visited };
}

/**
 * Runs `fn` outside every reading, as work no caller's reading is waiting on: the readings it opens are no one's
 * within, and its writes move none.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function outsideReadings(fn) {
    return current.exit(fn);
}

/**
 * Has each snapshot this module takes of `store` remember what `now()` was when it was taken.
 * @param {object} store
 * @param {unknown} key
 * @param {() => unknown} now
 */
export function rememberAtSnapshots(store, key, now) {
    let facts = factsOf.get(store);
    if (!facts) factsOf.set(store, facts = new Map());
    facts.set(key, now);
}

/**
 * What `key`'s `now()` was when the current reading's snapshot of `store` was taken, taking the snapshot if it has none
 * yet; outside a reading, or for a store not read through snapshots, what it is now.
 * @param {object} store
 * @param {unknown} key
 */
export function asOfSnapshot(store, key) {
    const now = factsOf.get(store)?.get(key);
    if (!now) throw new Error('asOfSnapshot: nothing remembered under this key');
    const native = nativeOf.get(store);
    const r = active();
    if (!native || !r) return now();
    return held(r, store, native).facts.get(key);
}

/**
 * @param {Reading} r
 * @param {object} store
 * @param {any} native
 * @returns {Held}
 */
function held(r, store, native) {
    let h = r.held.get(native);
    if (!h) {
        const snapshot = native.snapshot();
        const visits = snapshot.visited();
        for (let at = /** @type {Reading | null} */ (r); at; at = at.parent) at.visits.add(visits);
        const facts = new Map();
        for (const [key, now] of factsOf.get(store) ?? []) facts.set(key, now());
        h = { snapshot, facts };
        r.held.set(native, h);
    }
    return h;
}

/**
 * Moves the current reading, and each it is inside, past a write to `store` made on its behalf elsewhere (as by a
 * queue that commits many callers' records at once).
 * @param {object} store
 */
export function wrote(store) {
    const native = nativeOf.get(store);
    if (native) moved(native);
}

/**
 * @param {object} native
 */
function moved(native) {
    for (let r = current.getStore() ?? null; r; r = r.parent) {
        const h = r.held.get(native);
        if (!h) continue;
        h.snapshot.release();
        r.held.delete(native);
    }
}

/**
 * @param {any} native a store of the binding
 * @param {string[]} reads the names of the reads a snapshot has
 */
function throughSnapshots(native, reads) {
    /** @type {Record<string, any>} */
    const store = {};
    for (const name of reads) {
        store[name] = (/** @type {unknown[]} */ ...args) => {
            const r = active();
            if (r) return held(r, store, native).snapshot[name](...args);
            const snapshot = native.snapshot();
            try {
                return snapshot[name](...args);
            } finally {
                snapshot.release();
            }
        };
    }
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(native))) {
        if (name === 'constructor' || name === 'snapshot' || typeof native[name] !== 'function') continue;
        store[name] = (/** @type {unknown[]} */ ...args) => {
            const out = native[name](...args);
            if (typeof out?.then !== 'function') return out;
            return out.then(
                (/** @type {unknown} */ value) => {
                    moved(native);
                    return value;
                },
                (/** @type {unknown} */ error) => {
                    moved(native);
                    throw error;
                },
            );
        };
    }
    store.snapshot = () => native.snapshot();
    nativeOf.set(store, native);
    return store;
}

/**
 * The binding with its stores read through snapshots.
 * @param {any} binding
 */
export function withSnapshotReads(binding) {
    const reads = Object.getOwnPropertyNames(binding.Snapshot.prototype).filter(n => n !== 'constructor' && n !== 'release' && n !== 'visited');
    return {
        ...binding,
        Store: {
            open: async (/** @type {string} */ dir) => throughSnapshots(await binding.Store.open(dir), reads),
            openReadOnly: async (/** @type {string} */ dir) => throughSnapshots(await binding.Store.openReadOnly(dir), reads),
            openSync: (/** @type {string} */ dir) => throughSnapshots(binding.Store.openSync(dir), reads),
        },
    };
}
