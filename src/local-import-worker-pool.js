import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import { getConfigFilePath, getConfigValue } from './util.js';

const WORKER_MODULE_PATH = fileURLToPath(new URL('./local-import-worker.js', import.meta.url));

const DEFAULT_POOL_SIZE_CAP = 16;

const WORKER_IDLE_MS = 30_000;

/**
 * @typedef {object} WorkerPoolTask
 * @property {number} id
 * @property {(result: any) => void} onParsed
 * @property {(result: any) => void} onDone
 * @property {(err: Error) => void} reject
 */

/**
 * @typedef {object} PoolWorkerSlot
 * @property {Worker} worker
 * @property {WorkerPoolTask | null} currentTask
 * @property {NodeJS.Timeout | null} idleTimer
 */

export class LocalImportWorkerPool {
    /**
     * Workers start when a task needs one and stop after `idleMs` without work.
     * @param {number} size Most workers at once.
     * @param {{ workerPath?: string, idleMs?: number }} [options]
     */
    constructor(size, { workerPath = WORKER_MODULE_PATH, idleMs = WORKER_IDLE_MS } = {}) {
        this.size = Math.max(1, size);
        this.workerPath = workerPath;
        this.idleMs = idleMs;
        /** @type {PoolWorkerSlot[]} */
        this.slots = [];
        /** @type {WorkerPoolTask[]} */
        this.pending = [];
        /** @type {Map<number, { id: number, sourcePath: string, format: string, allowIdentityFallback: boolean }>} */
        this.taskArgsById = new Map();
        this.nextId = 0;
        this.disposed = false;
    }

    _spawnSlot() {
        const worker = new Worker(this.workerPath, { workerData: { configFilePath: getConfigFilePath() } });
        /** @type {PoolWorkerSlot} */
        const slot = { worker, currentTask: null, idleTimer: null };
        this.slots.push(slot);

        worker.on('message', (result) => {
            const task = slot.currentTask;
            if (!task) return;

            if (result.phase === 'parsed') {
                task.onParsed(result);
                return;
            }

            slot.currentTask = null;
            this.taskArgsById.delete(task.id);
            if (result.ok) {
                task.onDone(result);
            } else {
                task.reject(new Error(result.error));
            }
            this._pump(slot);
        });

        worker.on('error', (err) => {
            const task = slot.currentTask;
            slot.currentTask = null;
            if (task) task.reject(err);
            this._remove(slot);
            if (!this.disposed) this._dispatch();
        });

        return slot;
    }

    /**
     * @param {PoolWorkerSlot} slot
     */
    _remove(slot) {
        if (slot.idleTimer) clearTimeout(slot.idleTimer);
        const index = this.slots.indexOf(slot);
        if (index !== -1) this.slots.splice(index, 1);
        slot.worker.terminate().catch(() => {});
    }

    /**
     * Gives the next pending task to an idle worker, or to a new one while under the size.
     */
    _dispatch() {
        if (this.disposed || this.pending.length === 0) return;
        const idle = this.slots.find(s => !s.currentTask);
        if (idle) {
            this._pump(idle);
        } else if (this.slots.length < this.size) {
            this._pump(this._spawnSlot());
        }
    }

    /**
     * @param {PoolWorkerSlot} slot
     */
    _pump(slot) {
        if (slot.currentTask || this.disposed) return;
        if (slot.idleTimer) {
            clearTimeout(slot.idleTimer);
            slot.idleTimer = null;
        }
        const task = this.pending.shift();
        if (!task) {
            slot.idleTimer = setTimeout(() => {
                if (!slot.currentTask) this._remove(slot);
            }, this.idleMs);
            slot.idleTimer.unref();
            return;
        }
        slot.currentTask = task;
        slot.worker.postMessage(this.taskArgsById.get(task.id));
    }

    /**
     * @param {string} sourcePath
     * @param {string} format
     * @param {boolean} allowIdentityFallback
     * @returns {Promise< { contentHash: string, jsonClassification: string | null, identityHash: string | null, avatarIdentityHash: string | null, animatedHash?: string | null, needsWrite: false } | { contentHash: string, jsonClassification: null, identityHash: string | null, avatarIdentityHash: string | null, animatedHash?: string | null, needsWrite: true, imageExtension: string, rawText: string, finish: (outcome: { type: 'no-write' } | { type: 'write' }) => Promise<{ outcome: string, image?: { image: Buffer, avatarHash: string, avatarIdentityHash: string, animatedHash: string | null } }> } >}
     */
    runPipeline(sourcePath, format, allowIdentityFallback) {
        const id = this.nextId++;
        this.taskArgsById.set(id, { id, sourcePath, format, allowIdentityFallback });
        return new Promise((resolve, reject) => {
            /** @type {WorkerPoolTask} */
            const task = {
                id,
                onParsed: (result) => {
                    resolve({
                        contentHash: result.contentHash,
                        jsonClassification: result.jsonClassification,
                        identityHash: result.identityHash,
                        avatarIdentityHash: result.avatarIdentityHash,
                        animatedHash: result.animatedHash ?? null,
                        needsWrite: true,
                        rawText: result.rawText,
                        imageExtension: result.imageExtension,
                        finish: (outcome) => this._finish(id, outcome),
                    });
                },
                onDone: (result) => {
                    resolve({
                        contentHash: result.contentHash,
                        jsonClassification: result.jsonClassification,
                        identityHash: result.identityHash,
                        avatarIdentityHash: result.avatarIdentityHash,
                        animatedHash: result.animatedHash ?? null,
                        needsWrite: false,
                    });
                },
                reject,
            };
            this.pending.push(task);
            this._dispatch();
        });
    }

    /**
     * @param {number} id
     * @param {{ type: 'no-write' } | { type: 'write' }} outcome
     * @returns {Promise<{ outcome: string, image?: { image: Buffer, avatarHash: string, avatarIdentityHash: string, animatedHash: string | null } }>}
     */
    _finish(id, outcome) {
        const slot = this.slots.find(s => s.currentTask?.id === id);
        return new Promise((resolve, reject) => {
            if (!slot) {
                reject(new Error(`local-import worker pool: no in-flight task for id ${id} (worker crashed or pool disposed between phases)`));
                return;
            }
            slot.currentTask.onDone = (result) => resolve({
                outcome: result.outcome,
                ...(result.image ? { image: { image: Buffer.from(result.image), avatarHash: result.avatarHash, avatarIdentityHash: result.avatarIdentityHash, animatedHash: result.animatedHash ?? null } } : {}),
            });
            slot.currentTask.reject = reject;
            slot.worker.postMessage({ id, type: 'continue', outcome: outcome.type === 'write' ? 'write' : 'no-write' });
        });
    }

    /**
     * @returns {Promise<void>}
     */
    async dispose() {
        this.disposed = true;
        for (const task of this.pending) {
            task.reject(new Error('local-import worker pool disposed before this task was dispatched'));
        }
        this.pending = [];
        await Promise.all(this.slots.map(slot => {
            if (slot.idleTimer) clearTimeout(slot.idleTimer);
            if (slot.currentTask) {
                slot.currentTask.reject(new Error('local-import worker pool disposed while this task was in flight'));
            }
            return slot.worker.terminate();
        }));
        this.slots = [];
    }
}

/**
 * @returns {number}
 */
export function resolveWorkerPoolSize() {
    const configured = getConfigValue('performance.localImportWorkerPoolSize', 0, 'number');
    if (Number.isInteger(configured) && configured > 0) {
        return configured;
    }
    const detected = os.cpus().length || 1;
    return Math.max(1, Math.min(detected, DEFAULT_POOL_SIZE_CAP));
}
