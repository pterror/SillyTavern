import { randomUUID } from 'node:crypto';

const COUNTED = Symbol('commits counted');

/** @typedef {{ run: string, at: number }} StoreRevision how many commits of a store had resolved; `run` names one opening of the store, and `at` counts from 0 in each */

/**
 * Counts a store's commits, so that a read can say how new it is: a revision taken before a read's first query is at
 * most what the read shows, and a read begun after a commit resolved shows it.
 * @template {{ commit: (records: object[]) => Promise<any> }} S
 * @param {S} store
 * @returns {S & { revision: () => StoreRevision }}
 */
export function countCommits(store) {
    const counted = /** @type {any} */ (store);
    if (counted[COUNTED]) return counted;
    const run = randomUUID();
    let at = 0;
    const commit = store.commit.bind(store);
    counted.commit = async (/** @type {object[]} */ records) => {
        const done = await commit(records);
        at++;
        return done;
    };
    counted.revision = () => ({ run, at });
    counted[COUNTED] = true;
    return counted;
}
