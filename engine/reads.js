import { AsyncLocalStorage } from 'node:async_hooks';

import { READS } from './binding.js';
import { guardDamaged } from './damaged.js';

/**
 * Snapshot-isolated reads. Within a `reading`, all reads of one store, across any awaits, see the store as of the
 * reading's first read of it. A write inside the reading (or a nested one) releases that snapshot, so reads after the
 * write settles include it. A read outside any reading uses a fresh snapshot per call.
 */

/**
 * @typedef {{ snapshot: any, facts: Map<unknown, unknown> }} Held
 * @typedef {{ meets: (changes: unknown) => boolean }} Visited key ranges reads depended on; `meets(changes)` is true
 *   if a `watch` changes object touched any of them
 * @typedef {{ parent: Reading | null, held: Map<object, Held>, visits: Set<Visited> | null, watched: boolean, ended: boolean }} Reading
 *   `visits`: of what was read in it, if it was opened with `openReading`; `watched`: it or one around it was
 */

/** @type {AsyncLocalStorage<Reading>} */
const current = new AsyncLocalStorage();

/** @type {WeakMap<object, object>} wrapped store -> native store */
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
 * Runs `read` in a new reading, ended (snapshots released) when it settles.
 * @template T
 * @param {() => Promise<T> | T} read
 * @returns {Promise<T>}
 */
export async function reading(read) {
    const parent = current.getStore() ?? null;
    const r = { parent, held: new Map(), visits: null, watched: parent?.watched ?? false, ended: false };
    try {
        return await current.run(r, read);
    } finally {
        end(r);
    }
}

/**
 * A reading with a manual lifetime: `run` enters it, `end` ends it; after `end`, reads in it take a fresh snapshot per
 * call. `visited()` covers everything read in it and in nested readings, including future reads.
 * @returns {{ run: <T>(fn: () => T) => T, end: () => void, visited: () => Visited }}
 */
export function openReading() {
    /** @type {Set<Visited>} */
    const visits = new Set();
    /** @type {Reading} */
    const r = { parent: current.getStore() ?? null, held: new Map(), visits, watched: true, ended: false };
    const visited = { meets: (/** @type {unknown} */ changes) => [...visits].some(v => v.meets(changes)) };
    return { run: fn => current.run(r, fn), end: () => end(r), visited: () => visited };
}

/**
 * Counts what an earlier reading read as read here too, where its result is used again.
 * @param {Visited} visited
 */
export function visitAgain(visited) {
    for (let at = current.getStore() ?? null; at; at = at.parent) at.visits?.add(visited);
}

/**
 * Runs `fn` outside any reading, for background work: readings it opens have no parent, and its writes don't release
 * the caller's snapshots.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function outsideReadings(fn) {
    return current.exit(fn);
}

/**
 * Records `now()` under `key` in every snapshot taken of `store`, for `asOfSnapshot`.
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
 * Value of `key`'s `now()` at the current reading's snapshot of `store` (taking the snapshot if needed). Outside a
 * reading, or for an unwrapped store, calls `now()`.
 * @param {object} store
 * @param {unknown} key
 */
export function asOfSnapshot(store, key) {
    const now = factsOf.get(store)?.get(key);
    if (!now) throw new Error('asOfSnapshot: key not registered with rememberAtSnapshots');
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
        const snapshot = native.snapshot({ watched: r.watched });
        if (r.watched) {
            const visits = snapshot.visited();
            for (let at = /** @type {Reading | null} */ (r); at; at = at.parent) at.visits?.add(visits);
        }
        const facts = new Map();
        for (const [key, now] of factsOf.get(store) ?? []) facts.set(key, now());
        h = { snapshot, facts };
        r.held.set(native, h);
    }
    return h;
}

/**
 * Releases the current reading's and its ancestors' snapshots of `store` after a write made on its behalf elsewhere
 * (e.g. by a queue that batches many callers' commits).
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
 * @param {any} native binding store
 */
function throughSnapshots(native) {
    /** @type {Record<string, any>} */
    const store = {};
    /** @returns {import('./damaged.js').DamagedKind} */
    const kindOf = (/** @type {string} */ read, /** @type {unknown[]} */ [query]) =>
        read !== 'chatQuery' ? 'entity' : query === 'sessions' ? 'session' : 'message';
    const whole = (/** @type {any} */ out, /** @type {import('./damaged.js').DamagedKind} */ kind) =>
        typeof out?.then === 'function' ? out.then((/** @type {unknown} */ value) => guardDamaged(value, kind)) : guardDamaged(out, kind);
    for (const name of READS) {
        store[name] = (/** @type {unknown[]} */ ...args) => {
            const r = active();
            const snapshot = r ? held(r, store, native).snapshot : native.now;
            return whole(snapshot[name](...args), kindOf(name, args));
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
                    return guardDamaged(value, kindOf(name, args));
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
 * Wraps `binding` so each store's reads go through snapshots (see the module doc).
 * @param {any} binding
 */
export function withSnapshotReads(binding) {
    return {
        ...binding,
        Store: {
            open: async (/** @type {string} */ dir) => throughSnapshots(await binding.Store.open(dir)),
            openReadOnly: async (/** @type {string} */ dir) => throughSnapshots(await binding.Store.openReadOnly(dir)),
            openSync: (/** @type {string} */ dir) => throughSnapshots(binding.Store.openSync(dir)),
        },
    };
}
