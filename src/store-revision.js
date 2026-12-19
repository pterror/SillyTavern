import { randomUUID } from 'node:crypto';

import { asOfSnapshot, rememberAtSnapshots } from '../engine/reads.js';

const COUNTED = Symbol('commits counted');

/** @typedef {{ run: string, at: number }} StoreRevision how many commits of a store had resolved; `run` names one opening of the store, and `at` counts from 0 in each */

/**
 * Counts commits so reads can report freshness. Within a reading (`engine/reads.js`) the revision is taken at
 * snapshot time: never newer than what the reading sees, and includes every commit resolved before the snapshot.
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
