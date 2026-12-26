import { randomUUID } from 'node:crypto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTRY_TTL_MS = 10 * 60 * 1000;
const ENTRY_MAX = 200;
const STOP_WAIT_MS = 15000;

/**
 * @typedef {object} StopEntry
 * @property {string} id
 * @property {string|undefined} owner
 * @property {boolean} stopped
 * @property {boolean} discarded the page dropped the reply; nothing of it may be stored
 * @property {Array<() => void>} flushHooks
 * @property {Array<() => void|Promise<void>>} aborts
 * @property {{mes: string, node_id: string, extra?: object, alternatives?: {node_id: string, mes: string, extra: object}[]}|null} persisted the stored reply,
 *   shaped as `ReplyAnswer`
 * @property {(() => Promise<void>)|null} removePersisted deletes `persisted` from the store
 * @property {Set<Promise<unknown>>} persists in-flight reply writes
 * @property {{pending: any, text: string, reason: string, warning: object, storing: Promise<void>|null}|null} [unsaved] the
 *   reply, if it couldn't be stored; `storing`: while that is tried again
 * @property {boolean} done
 * @property {number} startedAt
 * @property {number} doneAt
 * @property {Promise<void>} settled
 * @property {() => void} settle
 */

/** @type {Map<string, StopEntry>} */
const entries = new Map();

function evict() {
    const now = Date.now();
    for (const [id, entry] of entries) {
        if (entry.done && now - entry.doneAt > ENTRY_TTL_MS) entries.delete(id);
    }
    for (const [id, entry] of entries) {
        if (entries.size < ENTRY_MAX) break;
        if (entry.done) entries.delete(id);
    }
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @returns {StopEntry}
 */
export function openGenerationStop(request, response) {
    evict();
    const headerId = request.get?.('X-Generation-Id');
    const id = typeof headerId === 'string' && UUID_RE.test(headerId) && !entries.has(headerId) ? headerId : randomUUID();
    /** @type {() => void} */
    let settle = () => { };
    const settled = new Promise(resolve => { settle = () => resolve(undefined); });
    /** @type {StopEntry} */
    const entry = {
        id, owner: request.user?.profile?.handle, stopped: false, discarded: false, flushHooks: [], aborts: [],
        persisted: null, removePersisted: null, persists: new Set(), unsaved: null, done: false, startedAt: Date.now(), doneAt: 0, settled, settle,
    };
    entries.set(id, entry);
    response.locals.generationStop = entry;
    if (!response.headersSent) response.setHeader('X-Generation-Id', id);
    return entry;
}

/**
 * @param {StopEntry|undefined} entry
 */
export function closeGenerationStop(entry) {
    if (!entry || entry.done) return;
    entry.done = true;
    entry.doneAt = Date.now();
    entry.settle();
}

/**
 * @param {(request: import('express').Request, response: import('express').Response) => Promise<any>} handler
 */
export function withGenerationStop(handler) {
    return async function (request, response) {
        const entry = entryOf(response) ?? openGenerationStop(request, response);
        try {
            return await handler(request, response);
        } finally {
            closeGenerationStop(entry);
        }
    };
}

/** @param {import('express').Response} response */
function entryOf(response) {
    return /** @type {StopEntry|undefined} */ (response?.locals?.generationStop);
}

/**
 * @param {import('express').Response} response
 */
export function generationIdFor(response) {
    return entryOf(response)?.id ?? randomUUID();
}

/** @param {import('express').Response} response */
export function isGenerationStopped(response) {
    return !!entryOf(response)?.stopped;
}

/**
 * @param {import('express').Response} response
 */
export function stoppableController(response) {
    const controller = new AbortController();
    onGenerationStop(response, () => controller.abort());
    return controller;
}

/**
 * @param {import('express').Response} response
 * @param {() => void|Promise<void>} fn
 */
export function onGenerationStop(response, fn) {
    const entry = entryOf(response);
    if (!entry) return;
    if (entry.stopped) {
        Promise.resolve().then(fn).catch(error => console.error('Generation stop hook failed:', error));
    } else {
        entry.aborts.push(fn);
    }
}

/**
 * @param {import('express').Response} response
 * @param {() => void} fn
 */
export function onGenerationStopFlush(response, fn) {
    const entry = entryOf(response);
    if (!entry || entry.stopped) return;
    entry.flushHooks.push(fn);
}

/**
 * @param {StopEntry|undefined} entry
 * @param {{mes: string, node_id: string, extra?: object}|null} persisted
 * @param {() => Promise<void>} remove deletes the stored reply on discard
 */
export function recordGenerationPersisted(entry, persisted, remove) {
    if (!entry || !persisted) return;
    entry.persisted = persisted;
    entry.removePersisted = remove;
}

/**
 * @param {StopEntry|undefined} entry
 * @returns {boolean} true when discarded; the caller must not store the reply
 */
export function isGenerationDiscarded(entry) {
    return !!entry?.discarded;
}

/**
 * Runs a reply write and tracks it in `persists`, so `discardGenerationById` waits for it.
 * @template T
 * @param {StopEntry|undefined} entry
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export function trackGenerationPersist(entry, run) {
    const running = run();
    if (!entry) return running;
    entry.persists.add(running);
    const untrack = () => { entry.persists.delete(running); };
    running.then(untrack, untrack);
    return running;
}

/**
 * Runs the flush hooks (hand off the partial reply for storing) when `flush`, then the aborts.
 * @param {StopEntry} entry
 * @param {{ flush: boolean }} options
 */
async function halt(entry, { flush }) {
    if (entry.done || entry.stopped) return;
    entry.stopped = true;
    const flushes = entry.flushHooks.splice(0);
    for (const each of flush ? flushes : []) {
        try {
            each();
        } catch (error) {
            console.error('Generation stop flush failed:', error);
        }
    }
    for (const abort of entry.aborts.splice(0)) {
        try {
            await abort();
        } catch (error) {
            console.error('Generation stop abort failed:', error);
        }
    }
}

/**
 * @param {StopEntry} entry
 * @returns {Promise<boolean>} true if it did not finish within `STOP_WAIT_MS`
 */
async function settledInTime(entry) {
    let timer;
    const timedOut = await Promise.race([
        entry.settled.then(() => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(true), STOP_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    return /** @type {boolean} */ (timedOut);
}

/**
 * @param {string} id
 * @param {string|undefined} handle
 * @returns {Promise<{state: 'unknown'} | {state: 'stopped'|'finished'|'stopping'|'discarded', reply: StopEntry['persisted']}>} `reply`:
 *   the stored `ReplyAnswer`, once stored
 */
export async function stopGenerationById(id, handle) {
    const entry = entries.get(id);
    if (!entry || entry.owner !== handle) {
        return { state: 'unknown' };
    }
    await halt(entry, { flush: true });
    const timedOut = await settledInTime(entry);
    if (entry.discarded) return { state: 'discarded', reply: null };
    const state = timedOut ? 'stopping' : (entry.stopped ? 'stopped' : 'finished');
    return { state, reply: entry.persisted ?? null };
}

/**
 * Cancels the generation and deletes its reply, including one stored later. 'discarding': it did not finish within
 * `STOP_WAIT_MS`; 'failed': the stored reply could not be deleted.
 * @param {string} id
 * @param {string|undefined} handle
 * @returns {Promise<{state: 'unknown'|'discarded'|'discarding'|'failed'}>}
 */
export async function discardGenerationById(id, handle) {
    const entry = entries.get(id);
    if (!entry || entry.owner !== handle) {
        return { state: 'unknown' };
    }
    entry.discarded = true;
    entry.unsaved = null;
    await halt(entry, { flush: false });
    const timedOut = await settledInTime(entry);
    if (!await removeDiscarded(entry)) return { state: 'failed' };
    return { state: timedOut ? 'discarding' : 'discarded' };
}

/**
 * Deletes the reply of a discarded generation, once a write under way is over.
 * @param {StopEntry} entry
 * @returns {Promise<boolean>} false if it couldn't be deleted
 */
async function removeDiscarded(entry) {
    await Promise.allSettled([...entry.persists]);
    const remove = entry.removePersisted;
    entry.persisted = null;
    entry.removePersisted = null;
    try {
        await remove?.();
        return true;
    } catch (error) {
        console.error('cannot delete discarded generation reply:', error);
        return false;
    }
}

/**
 * Cancels a generation as `discardGenerationById` does, without waiting for its end.
 * @param {StopEntry} entry
 * @returns {{ gone: Promise<unknown>, halted: Promise<void> }} `gone`: nothing of the reply is stored from then on;
 *   `halted`: the backend was told, so an abort can't end what it is asked next
 */
export function dropGeneration(entry) {
    entry.discarded = true;
    entry.unsaved = null;
    const halted = halt(entry, { flush: false });
    return { gone: removeDiscarded(entry), halted };
}

/**
 * @param {string} id
 * @param {string|undefined} handle
 * @returns {StopEntry|undefined}
 */
export function generationEntryOf(id, handle) {
    const entry = entries.get(id);
    return entry && entry.owner === handle ? entry : undefined;
}
