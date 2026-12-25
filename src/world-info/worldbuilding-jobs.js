import { LOOP_CHECK_VISITS_PER_WRITE } from '@st/worldbuilding/protocol';

/**
 * @typedef {{ entry: string, kind: string, entries: string[] }} UnreachableLoop
 * @typedef {'relations' | 'names' | 'entries'} Touched
 */

/**
 * @typedef {object} JobSteps
 * @property {() => Promise<{ book: bigint, changedSources: bigint[], unreachableLoops?: UnreachableLoop[], touched: Touched } | null>} worldbuildingJobStep
 * @property {() => Promise<boolean>} anyWorldbuildingJob
 * @property {(book: bigint, records: object[], alsoChanged: bigint[]) => Promise<UnreachableLoop[]>} unreachableLoops
 */


export class WorldbuildingJobs {
    /**
     * @param {JobSteps} books
     */
    constructor(books) {
        this.books = books;
        /** @type {Promise<void> | null} */
        this.running = null;
        this.runAgain = false;
        this.closed = false;
        /** @type {Set<string>} */
        this.failed = new Set();
        /** @type {Map<bigint, UnreachableLoop[]>} */
        this.loopsLeftByWorld = new Map();
        /** @type {Set<bigint>} */
        this.worldsWithJobsSinceStart = new Set();
        /** @type {((book: bigint, touched: Touched) => void) | null} */
        this.onStepDone = null;
    }

    /**
     * Runs a step of a job. A job whose step failed is logged, and not run again until the store is next opened, so the
     * others go on.
     * @template T
     * @param {bigint} book
     * @param {string} what
     * @param {() => Promise<T>} step
     * @returns {Promise<T | 'missing'>} 'missing' as well when it failed
     */
    async attempt(book, what, step) {
        const job = `${what} in lorebook ${book}`;
        if (this.failed.has(job)) return 'missing';
        try {
            return await step();
        } catch (error) {
            this.failed.add(job);
            console.error(`background work failed: ${job}:`, error);
            return 'missing';
        }
    }

    /**
     * @param {bigint} [book]
     * @returns {Promise<void>}
     */
    start(book) {
        if (book !== undefined && !this.worldsWithJobsSinceStart.has(book)) {
            this.worldsWithJobsSinceStart.add(book);
            this.loopsLeftByWorld.set(book, []);
        }
        if (this.running) {
            this.runAgain = true;
            return this.running;
        }
        this.running = this.run().finally(() => {
            this.running = null;
            if (this.runAgain && !this.closed) {
                this.runAgain = false;
                this.start();
            }
        });
        return this.running;
    }

    async run() {
        while (!this.closed) {
            await new Promise(resolve => setImmediate(resolve));
            if (this.closed) return;
            let step;
            try {
                step = await this.books.worldbuildingJobStep();
            } catch (error) {
                console.error('worldbuilding job step failed; retrying on next store open:', error);
                return;
            }
            if (!step) {
                this.worldsWithJobsSinceStart.clear();
                return;
            }
            const loops = step.unreachableLoops ?? (step.changedSources.length === 0 ? [] : await this.books.unreachableLoops(step.book, [], step.changedSources));
            if (loops.length > 0) {
                const kept = this.loopsLeftByWorld.get(step.book) ?? [];
                kept.push(...loops);
                this.loopsLeftByWorld.set(step.book, kept.slice(-LOOP_CHECK_VISITS_PER_WRITE));
            }
            this.onStepDone?.(step.book, step.touched);
        }
    }

    /**
     * @param {bigint} book
     * @returns {UnreachableLoop[]}
     */
    loopsLeft(book) {
        return this.loopsLeftByWorld.get(book) ?? [];
    }

    async resume() {
        if (await this.books.anyWorldbuildingJob()) this.start();
    }

    async settled() {
        while (this.running) await this.running;
    }

    async close() {
        this.closed = true;
        if (this.running) await this.running;
    }
}
