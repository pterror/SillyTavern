import { getRequestHeaders } from './request-headers.js';

/** @type {Set<string>} */
const active = new Set();
/** @type {Set<string>} */
const begun = new Set();
/** @type {Map<string, Promise<StopResult|null>>} */
const stops = new Map();
/** @type {string|null} */
let streamId = null;

/**
 * @typedef {object} StopResult
 * @property {'stopped'|'finished'|'stopping'|'discarded'|'unknown'} state
 * @property {import('./generation-request.js').ReplyAnswer|null} [reply] Set once the reply is stored.
 * @property {number} [turn] Number of the last turn of the round it was in.
 */

function newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * @param {string} [id] a generation the server started, or a round, so that `stopServerGenerations` stops it too
 * @returns {string}
 */
export function beginServerGeneration(id = newId()) {
    active.add(id);
    begun.add(id);
    return id;
}

/**
 * @param {string} id
 * @returns {boolean} whether `beginServerGeneration` was ever called with it
 */
export const wasBegunHere = id => begun.has(id);

/**
 * Marks `id` as streaming; `takeStreamStopResult` collects its stop result when the stream ends.
 * @param {string} id
 */
export function streamServerGeneration(id) {
    streamId = id;
}

/**
 * @param {string} id
 */
export function endServerGeneration(id) {
    active.delete(id);
}

export function stopServerGenerations() {
    for (const id of active) {
        active.delete(id);
        stops.set(id, fetch(`/api/generation/generate/stop/${encodeURIComponent(id)}`, {
            method: 'POST',
            headers: getRequestHeaders(),
            keepalive: true,
        }).then(response => response.ok ? response.json() : (response.status === 404 ? { state: 'unknown' } : null))
            .catch(() => null));
    }
}

/**
 * Cancels the generation server-side without storing any partial reply, even if a stop was already requested.
 * @param {string} id
 * @returns {Promise<{ state: string } | null>} Null if the request failed.
 */
export function discardServerGeneration(id) {
    active.delete(id);
    stops.delete(id);
    if (streamId === id) streamId = null;
    return fetch(`/api/generation/generate/discard/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: getRequestHeaders(),
        keepalive: true,
    }).then(response => response.json()).catch(() => null);
}

/**
 * @param {string} id
 * @returns {Promise<StopResult|null>|undefined}
 */
export function takeStopResult(id) {
    const stop = stops.get(id);
    stops.delete(id);
    return stop;
}

/**
 * @returns {Promise<StopResult|null|undefined>}
 */
export async function takeStreamStopResult() {
    const id = streamId;
    streamId = null;
    if (!id) return undefined;
    active.delete(id);
    const stop = stops.get(id);
    stops.delete(id);
    return stop ? await stop : undefined;
}
