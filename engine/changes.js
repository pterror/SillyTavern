import { reading } from './reads.js';

/**
 * Thrown by `commit` when a record's `basis` no longer matches the current version of what it changes (an entity's,
 * message field's or draft's `version` as reads return it; null for absent). The commit writes nothing; the caller
 * should recompute the change from a fresh read.
 */
export class Conflict extends Error {
    /**
     * @param {{ conflict: string, of: string, basis: bigint | null, now: bigint | null }} stale `of`: what the basis
     *   names; `basis`: the stale version; `now`: the current version
     */
    constructor({ conflict, of, basis, now }) {
        super(conflict);
        this.of = of;
        this.basis = basis;
        this.now = now;
    }
}

/**
 * @param {any} store binding store
 */
function throwingConflicts(store) {
    const commit = store.commit;
    store.commit = (/** @type {object[]} */ records) => commit(records).then((/** @type {any} */ out) => {
        if (!Array.isArray(out)) throw new Conflict(out);
        return out;
    });
    return store;
}

/**
 * Wraps `binding` so each store's `commit` throws `Conflict` on a stale basis.
 * @param {any} binding
 */
export function withConflicts(binding) {
    return {
        ...binding,
        Store: {
            open: async (/** @type {string} */ dir) => throwingConflicts(await binding.Store.open(dir)),
            openReadOnly: async (/** @type {string} */ dir) => throwingConflicts(await binding.Store.openReadOnly(dir)),
            openSync: (/** @type {string} */ dir) => throwingConflicts(binding.Store.openSync(dir)),
        },
    };
}

/**
 * Retries `change` until it settles with anything but a `Conflict`. Each attempt runs in a fresh `reading`, so it sees
 * the store as of its start. A conflicting commit writes nothing, so only the last attempt's commit lands; other
 * writes an attempt makes are repeated on retry. If two consecutive attempts conflict on the same `of` and `basis`,
 * `change` didn't read fresh state and would retry forever, so that conflict is rethrown.
 * @template T
 * @param {() => Promise<T>} change
 * @returns {Promise<T>}
 */
export async function changing(change) {
    /** @type {Conflict | null} */
    let last = null;
    for (;;) {
        try {
            return await reading(change);
        } catch (error) {
            if (!(error instanceof Conflict)) throw error;
            if (last && last.of === error.of && last.basis === error.basis) throw error;
            last = error;
        }
    }
}

/**
 * @param {any} store binding store
 */
function toldBeforeResolving(store) {
    /** @type {Set<(changes: any) => void>} */
    const watchers = new Set();
    let told = 0;
    /** @type {{ seq: number, resolve: () => void }[]} */
    let waiting = [];
    const watch = store.watch.bind(store);
    store.watch = (/** @type {(changes: any) => void} */ watcher) => {
        if (watchers.size === 0) {
            watch((/** @type {any} */ changes) => {
                for (const each of watchers) each(changes);
                told = changes.seq;
                waiting = waiting.filter(w => (w.seq <= told ? (w.resolve(), false) : true));
            });
        }
        watchers.add(watcher);
    };
    const commit = store.commit;
    store.commit = (/** @type {object[]} */ records) => commit(records).then(async (/** @type {unknown} */ out) => {
        const seq = store.told();
        if (watchers.size > 0 && seq > told) await new Promise(resolve => waiting.push({ seq, resolve: () => resolve(undefined) }));
        return out;
    });
    return store;
}

/**
 * Wraps `binding` so each store's `commit` resolves only after its `watch` callbacks have received the commit's
 * changes, so code after `await commit(...)` sees every affected view already invalidated.
 * @param {any} binding
 */
export function withWatchesTold(binding) {
    return {
        ...binding,
        Store: {
            open: async (/** @type {string} */ dir) => toldBeforeResolving(await binding.Store.open(dir)),
            openReadOnly: async (/** @type {string} */ dir) => toldBeforeResolving(await binding.Store.openReadOnly(dir)),
            openSync: (/** @type {string} */ dir) => toldBeforeResolving(binding.Store.openSync(dir)),
        },
    };
}
