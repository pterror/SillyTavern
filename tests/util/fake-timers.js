import { jest } from 'bun:test';

/** Resolves after the pending promise jobs, and the jobs they queue, have run. */
export function flushPromiseJobs() {
    return new Promise(resolve => setImmediate(resolve));
}

/**
 * Jest's `advanceTimersByTimeAsync`, missing from bun:test: advances the fake clock by `ms`, firing due timers one at
 * a time in order and flushing promise jobs before and after each, so timers that jobs set within the window fire too.
 * A timer set during the advance for exactly the end time stays pending. Requires fake timers.
 * @param {number} ms
 */
export async function advanceTimersByTimeAsync(ms) {
    await flushPromiseJobs();
    if (ms <= 0) return;
    let reached = false;
    setTimeout(() => { reached = true; }, ms);
    while (!reached) {
        jest.advanceTimersToNextTimer();
        await flushPromiseJobs();
    }
}
