import { reading } from './reads.js';

/**
 * A commit is applied only while each version its records name as their `basis` is still the version of what that
 * record changes (an entity's `version`, a message field's or a draft's `version`, as reads give them; null for absent).
 * Otherwise it writes nothing and throws this, for its writer to compute the change again from the store as it is.
 */
export class Conflict extends Error {
    /**
     * @param {{ conflict: string, of: string, basis: bigint | null, now: bigint | null }} stale what the stale basis
     *   names, that basis, and the version of what it names
     */
    constructor({ conflict, of, basis, now }) {
        super(conflict);
        this.of = of;
        this.basis = basis;
        this.now = now;
    }
}

/**
 * @param {any} store a store of the binding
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
 * The binding with each store's `commit` throwing `Conflict` for a stale basis.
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
 * Runs `change` until it settles other than by a `Conflict`, each run in a reading of its own begun when it starts, so
 * that it reads the store as that run finds it. `change` reads what its change is computed from and commits records
 * naming what they read as their basis; a run a conflict ends has had its commit write nothing, so `change` commits
 * once, after any write a run may make again. A run that names again the stale basis the run before it was refused
 * for computed its change from no newer read, so it would be refused for ever: that conflict is thrown.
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
 * @param {any} store a store of the binding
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
 * The binding with each store's commit resolving only after its watchers (`watch`) were told of what it changed, so
 * that what a caller does after a commit sees every view the commit changed marked.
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
