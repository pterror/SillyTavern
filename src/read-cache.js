import { openReading, visitAgain } from '../engine/reads.js';

/** @typedef {import('../engine/reads.js').Visited} Visited */

/**
 * `seen`: how many of `#changes` it was checked against.
 * @typedef {{ value: any, visited: Visited, seen: number }} Entry
 */

// Changes held until every entry is checked against them; below it, an entry is checked when it is asked for.
const MOST_CHANGES = 256;

/**
 * Results of store reads, each kept until something it read changes. What a result needs besides the store belongs in
 * its key.
 */
export class ReadCache {
    /** @type {Map<string, Entry>} the last used last */
    #entries = new Map();
    /** @type {unknown[]} */
    #changes = [];
    #loading = 0;
    #most;

    /**
     * @param {any} store
     * @param {number} most results kept
     */
    constructor(store, most) {
        this.#most = most;
        store.watch((/** @type {unknown} */ changes) => {
            this.#changes.push(changes);
            // One being loaded is checked against all changes since its start.
            if (this.#changes.length >= MOST_CHANGES && this.#loading === 0) this.#check();
        });
    }

    /** @param {Entry} entry */
    #isCurrent(entry) {
        for (; entry.seen < this.#changes.length; entry.seen++) if (entry.visited.meets(this.#changes[entry.seen])) return false;
        return true;
    }

    #check() {
        for (const [key, entry] of this.#entries) {
            if (this.#isCurrent(entry)) entry.seen = 0;
            else this.#entries.delete(key);
        }
        this.#changes = [];
    }

    /** @param {string} key */
    forget(key) {
        this.#entries.delete(key);
    }

    /**
     * What `load` gives, as of now or since. It counts as read by the reading this is called in.
     * @template T
     * @param {string} key
     * @param {() => Promise<T>} load runs in a reading of its own
     * @returns {Promise<T>}
     */
    async get(key, load) {
        const found = this.#entries.get(key);
        this.#entries.delete(key);
        if (found && this.#isCurrent(found)) {
            this.#entries.set(key, found);
            visitAgain(found.visited);
            return found.value;
        }
        const seen = this.#changes.length;
        this.#loading++;
        const one = openReading();
        try {
            const value = await one.run(load);
            this.#entries.delete(key);
            this.#entries.set(key, { value, visited: one.visited(), seen });
            for (const oldest of this.#entries.keys()) {
                if (this.#entries.size <= this.#most) break;
                this.#entries.delete(oldest);
            }
            return value;
        } finally {
            one.end();
            this.#loading--;
        }
    }
}
