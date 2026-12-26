import crypto from 'node:crypto';

import { FAILURES_MAX } from '@st/characters/protocol';

/** @typedef {import('@st/server-ui').User} User */
/** @typedef {import('@st/characters/protocol').Job} Job */

const SHOWN_EVERY_MS = 300;

/**
 * Work the server goes on with by itself, by user. It is only in memory: a restart ends it.
 * @param {(user: User) => void} changed
 */
export function createJobs(changed) {
    /** @type {Map<string, Map<string, Job>>} */
    const jobs = new Map();
    const run = crypto.randomUUID();
    const showing = new Set();
    const showSoon = (/** @type {User} */ user) => {
        if (showing.has(user.handle)) return;
        showing.add(user.handle);
        setTimeout(() => {
            showing.delete(user.handle);
            changed(user);
        }, SHOWN_EVERY_MS);
    };

    return {
        /** @param {User} user */
        read: user => ({ run, jobs: Object.fromEntries([...jobs.get(user.handle) ?? []].map(([id, job]) => [id, structuredClone(job)])) }),
        /**
         * @param {User} user
         * @param {string} id
         */
        dismiss(user, id) {
            const mine = jobs.get(user.handle);
            if (mine?.get(id)?.state !== 'running') mine?.delete(id);
        },
        /**
         * Does `one` to each of `todo`, in order.
         * @template T
         * @param {User} user
         * @param {import('@st/characters/protocol').JobKind} kind
         * @param {T[]} todo
         * @param {{ one: (each: T, job: Job) => Promise<{ name: string, reason: string } | null>, kept?: (job: Job) => boolean }} o
         *   `one`: gives what failed, and rejects if the rest can't be done either; `kept`: whether the job is listed once
         *   it is over, default true
         * @returns {string} its id
         */
        start(user, kind, todo, { one, kept = () => true }) {
            const id = crypto.randomUUID();
            /** @type {Job} */
            const job = { id, kind, total: todo.length, done: 0, failed: 0, failures: [], state: 'running', imported: 0, replaced: false, last: null, already: 0, droppedGreetings: 0, lorebooks: 0 };
            const mine = jobs.get(user.handle) ?? new Map();
            jobs.set(user.handle, mine.set(id, job));
            void (async () => {
                try {
                    for (const each of todo) {
                        const failed = await one(each, job);
                        job.done++;
                        if (failed) {
                            job.failed++;
                            if (job.failures.length < FAILURES_MAX) job.failures.push(/** @type {any} */ (failed));
                        }
                        showSoon(user);
                        await new Promise(resolve => setImmediate(resolve));
                    }
                    job.state = 'done';
                } catch (error) {
                    console.error(`[characters] "${kind}" stopped after ${job.done} of ${job.total}:`, error);
                    job.state = 'stopped';
                }
                if (!kept(job)) mine.delete(id);
                changed(user);
            })();
            return id;
        },
    };
}
