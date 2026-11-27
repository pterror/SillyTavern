import { randomUUID } from 'node:crypto';

import { asOfSnapshot, rememberAtSnapshots } from '../engine/reads.js';

const COUNTED = Symbol('commits counted');

/** @typedef {{ run: string, at: number }} StoreRevision how many commits of a store had resolved; `run` names one opening of the store, and `at` counts from 0 in each */

/**
 * Counts a store's commits, so that a read can say how new it is: within a reading (`engine/reads.js`) the revision is
 * the one when its snapshot was taken, so it is at most what the reading's reads show, and a reading whose snapshot was
 * taken after a commit resolved shows it.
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
    rememberAtSnapshots(counted, COUNTED, () => at);
    counted.revision = () => ({ run, at: /** @type {number} */ (asOfSnapshot(counted, COUNTED)) });
    counted[COUNTED] = true;
    return counted;
}
