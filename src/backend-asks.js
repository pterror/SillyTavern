/**
 * What is asked of a model's server besides replies: its models, its `/props`, token counts. While a server isn't
 * ready, one request at a time finds out whether it is again, whatever number of texts wait to be counted; the others
 * fail at once.
 */
import { fetchOutgoing } from './outgoing-fetch.js';
import { trimV1 } from './util.js';

const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);
/** Those of a server that is starting or loading a model, and of a proxy whose server isn't there. */
const NOT_READY_STATUSES = new Set([502, 503, 504]);

export const FAILURE_KEPT_MS = 5000;
const MOST_WAIT_MS = 30_000;
const RETRY_TIMEOUT_MS = 10_000;
const MOST_AT_ONCE = 16;

/**
 * @typedef {{ url: string, init: RequestInit }} Request
 * @typedef {object} Failure
 * @property {number} until until then nothing else is asked
 * @property {number} wait ms until `again` is asked with nobody asking anything
 * @property {Request} again its answer tells that the server is ready
 * @property {ReturnType<typeof setTimeout> | undefined} timer
 */

/**
 * @typedef {object} Server
 * @property {string} address
 * @property {Failure | null} failure
 * @property {number} asked requests without an answer yet
 * @property {number} atOnce most of `asked`: one until the server answers, then more with each answer
 * @property {(() => void)[]} queue
 * @property {number} recoveries
 */

/** @type {Map<string, Server>} */
const servers = new Map();
/** @type {(() => void)[]} */
const listeners = [];
let isAnyoneThere = () => false;

/** Why a server wasn't asked, or that it failed. It is logged already. */
export class ServerNotReady extends Error {}

/**
 * @param {string} address as in a connection's settings
 * @returns {Server}
 */
function serverAt(address) {
    const key = trimV1(String(address ?? '').replace('localhost', '127.0.0.1').replace(/\/+$/, '')).replace(/\/api$/, '');
    let server = servers.get(key);
    if (!server) {
        server = { address: key, failure: null, asked: 0, atOnce: 1, queue: [], recoveries: 0 };
        servers.set(key, server);
    }
    return server;
}

/** @param {Server} server */
function logged({ address }) {
    try {
        return new URL(address).origin;
    } catch {
        return address;
    }
}

/**
 * @param {unknown} error
 * @returns {string|null}
 */
function unreachableCode(error) {
    const value = /** @type {any} */ (error);
    const code = value?.code ?? value?.cause?.code;
    return typeof code === 'string' && UNREACHABLE_CODES.has(code) ? code : null;
}

/**
 * @param {Server} server
 * @param {string} reason
 * @param {Request} again
 */
function failed(server, reason, again) {
    const until = Date.now() + FAILURE_KEPT_MS;
    server.atOnce = 1;
    if (server.failure) {
        server.failure.until = until;
        return;
    }
    server.failure = { until, wait: FAILURE_KEPT_MS, again, timer: undefined };
    console.warn(`The server at ${logged(server)} isn't ready (${reason}). Token counts may be estimates until it is.`);
    askLater(server, server.failure);
}

/** @param {Server} server */
function worked(server) {
    if (!server.failure) return;
    clearTimeout(server.failure.timer);
    server.failure = null;
    server.recoveries++;
    console.info(`The server at ${logged(server)} is ready again.`);
    for (const listener of listeners) listener();
}

/**
 * @param {Server} server
 * @param {Failure} failure
 */
function askLater(server, failure) {
    failure.timer = setTimeout(async () => {
        if (isAnyoneThere() && Date.now() >= failure.until) {
            failure.wait = Math.min(2 * failure.wait, MOST_WAIT_MS);
            await askAgain(server, failure);
        }
        if (server.failure === failure) askLater(server, failure);
    }, failure.wait);
    failure.timer.unref?.();
}

/**
 * @param {Server} server
 * @param {Failure} failure
 */
async function askAgain(server, failure) {
    const { url, init } = failure.again;
    failure.until = Date.now() + FAILURE_KEPT_MS;
    try {
        const reply = await sent(server, url, { ...init, signal: AbortSignal.timeout(RETRY_TIMEOUT_MS) }, failure.again);
        await reply.body?.cancel();
    } catch {
        // Not ready yet.
    }
}

/**
 * @param {Server} server
 * @param {string} url
 * @param {RequestInit} init
 * @param {Request} again
 */
async function sent(server, url, init, again) {
    let reply;
    try {
        reply = await fetchOutgoing(url, init);
    } catch (error) {
        const code = unreachableCode(error);
        if (code) failed(server, code, again);
        throw error;
    }
    if (NOT_READY_STATUSES.has(reply.status)) {
        failed(server, `${reply.status} ${reply.statusText}`, again);
    } else {
        server.atOnce = Math.min(2 * server.atOnce, MOST_AT_ONCE);
        if (url === again.url) worked(server);
        else if (server.failure) void askAgain(server, server.failure);
    }
    return reply;
}

/** @param {Server} server */
function refuseIfFailing(server) {
    if (server.failure && Date.now() < server.failure.until) throw new ServerNotReady(`The server at ${logged(server)} isn't ready`);
}

/** @param {Server} server */
async function turn(server) {
    if (server.asked < server.atOnce) server.asked++;
    else await new Promise(resolve => { server.queue.push(() => resolve(undefined)); });
}

/** @param {Server} server */
function turnOver(server) {
    server.asked--;
    while (server.queue.length > 0 && server.asked < server.atOnce) {
        server.asked++;
        server.queue.shift()?.();
    }
}

/**
 * `fetchOutgoing` to a model's server for anything but a reply.
 * @param {string} url
 * @param {RequestInit} init
 * @param {object} options
 * @param {string} options.server its address as in the connection's settings
 * @param {boolean} [options.always] for what the user asks for: asked although the server just failed, and answered with
 *   what came of it
 * @param {string} [options.readyAt] an address that answers only once the server is ready, if `url` may answer before
 * @returns {Promise<Response>}
 * @throws {ServerNotReady} unless `always`
 */
export async function askServer(url, init, { server: address, always = false, readyAt = url }) {
    const server = serverAt(address);
    const again = { url: readyAt, init: readyAt === url ? init : { headers: init.headers } };
    if (always) return sent(server, url, init, again);
    refuseIfFailing(server);
    await turn(server);
    try {
        refuseIfFailing(server);
        const reply = await sent(server, url, init, again);
        if (!NOT_READY_STATUSES.has(reply.status)) return reply;
        await reply.body?.cancel();
        throw new ServerNotReady(`${url} answered ${reply.status}`);
    } catch (error) {
        throw unreachableCode(error) ? new ServerNotReady(String(error), { cause: error }) : error;
    } finally {
        turnOver(server);
    }
}

/**
 * Lets the next request find out whether a server that failed is ready, however short ago it failed: for a reply, whose
 * prompt should be counted exactly if it can be.
 * @param {string | undefined} address
 */
export function askAfresh(address) {
    const { failure } = serverAt(address ?? '');
    if (failure) failure.until = 0;
}

/**
 * @param {string | undefined} address
 * @returns {boolean} whether the server failed and wasn't found ready since
 */
export function isFailing(address) {
    return serverAt(address ?? '').failure !== null;
}

/**
 * @param {string | undefined} address
 * @returns {number} how often the server was found ready after it failed: what was estimated before is out of date
 */
export function recoveriesOf(address) {
    return serverAt(address ?? '').recoveries;
}

/** @returns {number} `recoveriesOf` of all servers */
export function allRecoveries() {
    let sum = 0;
    for (const { recoveries } of servers.values()) sum += recoveries;
    return sum;
}

/** @param {() => void} listener called when a server that failed is found ready */
export function onServerReady(listener) {
    listeners.push(listener);
}

/** @param {() => boolean} isThere servers that failed are asked again by themselves only while it says so */
export function askAgainWhile(isThere) {
    isAnyoneThere = isThere;
}

/**
 * Logs a request that failed, unless it is known that the server fails.
 * @param {string} address
 * @param {unknown} error
 * @param {() => void} log
 */
export function logBackendFailure(address, error, log) {
    if (error instanceof ServerNotReady) return;
    const code = unreachableCode(error);
    if (!code) return log();
    const server = serverAt(address);
    failed(server, code, { url: server.address, init: {} });
}

/** For tests. */
export function forgetServers() {
    for (const { failure } of servers.values()) clearTimeout(failure?.timer);
    servers.clear();
}
