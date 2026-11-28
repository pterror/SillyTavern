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
