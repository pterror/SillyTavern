import { jest } from 'bun:test';

/** Resolves once the promise jobs pending now, and those they queue in turn, have run. */
export function flushPromiseJobs() {
    return new Promise(resolve => setImmediate(resolve));
}

/**
 * Jest's `advanceTimersByTimeAsync`, which bun:test lacks: moves the fake clock `ms` on, firing the timers due by then
 * one at a time in order, with pending promise jobs run first and after each, so a timer set by a job within the time
 * fires too. A timer set during the advance for exactly its end is left pending. Fake timers must be in use.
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
