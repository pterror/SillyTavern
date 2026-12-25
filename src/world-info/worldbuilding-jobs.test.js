import assert from 'node:assert/strict';
import { afterEach, jest, spyOn, test } from 'bun:test';

import { WorldbuildingJobs } from './worldbuilding-jobs.js';

afterEach(() => {
    jest.restoreAllMocks();
});

test('a job that fails is logged once and lets the others go on', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    const left = new Map([[1n, 2], [2n, 2]]);
    /** @type {bigint[]} */
    const done = [];
    const jobs = new WorldbuildingJobs({
        async worldbuildingJobStep() {
            for (const [book, steps] of left) {
                if (steps === 0) continue;
                const step = await jobs.attempt(book, 'marking names', async () => {
                    if (book === 1n) throw new Error('bad value');
                    left.set(book, steps - 1);
                    done.push(book);
                    return { book, changedSources: [], touched: /** @type {const} */ ('names') };
                });
                if (step !== 'missing') return step;
            }
            return null;
        },
        anyWorldbuildingJob: async () => true,
        unreachableLoops: async () => [],
    });
    await jobs.resume();
    await jobs.settled();
    assert.deepEqual(done, [2n, 2n]);
    jobs.start();
    await jobs.settled();
    assert.deepEqual(logged.mock.calls.map(([line, error]) => [line, error.message]), [['background work failed: marking names in lorebook 1:', 'bad value']]);
});
