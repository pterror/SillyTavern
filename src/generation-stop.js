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
 * @property {boolean} discarded the page no longer wants the reply: nothing of it is stored
 * @property {Array<() => void>} flushHooks
 * @property {Array<() => void|Promise<void>>} aborts
 * @property {{mes: string, node_id: string, extra?: object, alternatives?: {node_id: string, mes: string, extra: object}[]}|null} persisted
 * @property {(() => Promise<void>)|null} removePersisted removes what `persisted` stored
 * @property {Set<Promise<unknown>>} persists the storings of the reply under way
 * @property {{pending: object, text: string, reason: string, warning: object}|null} [unsaved]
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
        const entry = openGenerationStop(request, response);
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
 * @param {() => Promise<void>} remove removes what was stored, when the generation is discarded
 */
export function recordGenerationPersisted(entry, persisted, remove) {
    if (!entry || !persisted) return;
    entry.persisted = persisted;
    entry.removePersisted = remove;
}

/**
 * @param {StopEntry|undefined} entry
 * @returns {boolean} whether the generation is discarded, so its reply is not to be stored
 */
export function isGenerationDiscarded(entry) {
    return !!entry?.discarded;
}

/**
 * Runs a storing of the generation's reply, which a discard waits for before it answers.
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
 * Ends the generation's work: its flushes, which hand what was generated so far on to be stored, when `flush`; then its
 * aborts.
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
 * @returns {Promise<boolean>} whether it did not end within the stop's wait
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
 * @returns {Promise<{state: 'unknown'} | {state: 'stopped'|'finished'|'stopping', mes: string|null, node_id: string|null, extra: object|null}>}
 */
export async function stopGenerationById(id, handle) {
    const entry = entries.get(id);
    if (!entry || entry.owner !== handle) {
        return { state: 'unknown' };
    }
    await halt(entry, { flush: true });
    const timedOut = await settledInTime(entry);
    if (entry.discarded) return { state: 'discarded', mes: null, node_id: null, extra: null };
    const state = timedOut ? 'stopping' : (entry.stopped ? 'stopped' : 'finished');
    return { state, mes: entry.persisted?.mes ?? null, node_id: entry.persisted?.node_id ?? null, extra: entry.persisted?.extra ?? null, ...(entry.persisted?.alternatives?.length ? { alternatives: entry.persisted.alternatives } : {}) };
}

/**
 * Cancels the generation and stores nothing of its reply: what a stop or the generation's end stored already is removed,
 * and a reply stored after this is removed as it is stored. 'discarding' when the generation hadn't ended within the
 * wait; 'failed' when what was stored could not be removed.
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
    await Promise.allSettled([...entry.persists]);
    const remove = entry.removePersisted;
    entry.persisted = null;
    entry.removePersisted = null;
    if (remove) {
        try {
            await remove();
        } catch (error) {
            console.error('Could not remove the reply of a discarded generation:', error);
            return { state: 'failed' };
        }
    }
    return { state: timedOut ? 'discarding' : 'discarded' };
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 */
export async function handleGenerationDiscard(request, response) {
    const result = await discardGenerationById(request.params.id, request.user?.profile?.handle);
    if (result.state === 'unknown') {
        return response.status(404).json(result);
    }
    return response.status(result.state === 'failed' ? 500 : 200).json(result);
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 */
export async function handleGenerationStop(request, response) {
    const result = await stopGenerationById(request.params.id, request.user?.profile?.handle);
    if (result.state === 'unknown') {
        return response.status(404).json(result);
    }
    return response.json(result);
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
