import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

/**
 * The e2e harness reaches loopback only: no test may reach a real service. Loaded into each e2e server (`--import`,
 * `e2e-st-server.js`), it refuses the server's outgoing requests to anything else, before any name is looked up or
 * connection made (fetch, name lookups, and TCP and TLS connections), and writes each one to the file
 * `ST_E2E_REJECTED_LOG` names, which fails the test that made it (`frontend/fixtures.js`). The page's own requests are
 * kept in there too. The default API, AI Horde, which every new account and every page's status check asks, is
 * answered by a stand-in for a working Horde with one text model (`HORDE_MODEL`), and isn't counted; a request to a
 * Horde route the stand-in doesn't answer is refused like any other. A test that wants replies connects a local mock.
 */

/**
 * @param {string} host a host name or address, IPv6 ones bracketed or not
 * @returns {boolean} whether it is this machine's loopback
 */
export function isLoopbackHost(host) {
    const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
    return bare === 'localhost' || bare === '::1' || /^127(\.\d{1,3}){3}$/.test(bare) || bare === '::ffff:127.0.0.1';
}

/**
 * @param {URL} url
 * @returns {boolean} whether a request to it leaves the machine: a network URL whose host isn't loopback
 */
export function leavesMachine(url) {
    return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && !isLoopbackHost(url.hostname);
}

const REJECTED_CODE = 'E2E_NOT_LOOPBACK';

const log = process.env.ST_E2E_REJECTED_LOG;

/** The one text model the Horde stand-in serves */
export const HORDE_MODEL = 'e2e/Horde-Model';

const HORDE_ANSWERS = Object.freeze({
    'https://aihorde.net/api/v2/status/heartbeat': { message: 'OK' },
    'https://aihorde.net/api/v2/status/models?type=text': [{ name: HORDE_MODEL, count: 1, performance: 10, queued: 0, jobs: 0, eta: 0, type: 'text' }],
    'https://aihorde.net/api/v2/workers?type=text': [{ name: 'e2e worker', id: 'e2e-worker', type: 'text', online: true, trusted: true, models: [HORDE_MODEL], max_context_length: 4096, max_length: 512, performance: '10 tokens per second' }],
    'https://raw.githubusercontent.com/db0/AI-Horde-text-model-reference/main/db.json': {},
});

/**
 * @param {URL} url
 * @param {RequestInit | undefined} init
 * @returns {Response | null} what a working Horde answers, for the requests the stand-in serves
 */
function hordeAnswer(url, init) {
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET' || !Object.hasOwn(HORDE_ANSWERS, url.href)) return null;
    return Response.json(HORDE_ANSWERS[/** @type {keyof typeof HORDE_ANSWERS} */ (url.href)]);
}

/** @param {string} target */
function rejected(target) {
    if (log) fs.appendFileSync(log, `${target}\n`);
    return Object.assign(new Error(`The e2e harness reaches loopback only, so ${target} was refused`), { code: REJECTED_CODE });
}

if (log) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async function loopbackFetch(input, init) {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const horde = hordeAnswer(url, input instanceof Request ? { method: input.method } : init);
        if (horde) return horde;
        if (leavesMachine(url)) throw new TypeError('fetch failed', { cause: rejected(url.origin) });
        return realFetch(input, init);
    };

    /**
     * @param {unknown[]} args net.connect's or tls.connect's
     * @returns {string | null} the host it connects to; null for a local socket path
     */
    const hostOf = args => {
        const [first, second] = args;
        if (first && typeof first === 'object') {
            const options = /** @type {{ host?: string, path?: string }} */ (first);
            return options.path ? null : options.host ?? 'localhost';
        }
        if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
            return typeof second === 'string' ? second : 'localhost';
        }
        return null;
    };

    /**
     * @param {string} hostname
     * @returns {NodeJS.ErrnoException | null} why a lookup of it is refused; null when it may be looked up
     */
    const lookupError = hostname => {
        if (isLoopbackHost(hostname)) return null;
        return rejected(hostname);
    };
    const lookup = dns.lookup;
    dns.lookup = /** @type {typeof dns.lookup} */ (/** @type {unknown} */ (function (/** @type {string} */ hostname, /** @type {any[]} */ ...rest) {
        const rejection = lookupError(hostname);
        if (!rejection) return lookup.call(dns, hostname, ...rest);
        const callback = rest.at(-1);
        if (typeof callback === 'function') process.nextTick(() => callback(rejection));
        return undefined;
    }));
    const lookupPromise = dns.promises.lookup;
    dns.promises.lookup = /** @type {typeof dns.promises.lookup} */ (/** @type {unknown} */ (async function (/** @type {string} */ hostname, /** @type {any[]} */ ...rest) {
        const rejection = lookupError(hostname);
        if (rejection) throw rejection;
        return lookupPromise.call(dns.promises, hostname, ...rest);
    }));

    for (const module of [net, tls]) {
        const connect = module.connect;
        const guarded = /** @type {typeof net.connect} */ (/** @type {unknown} */ (function (/** @type {any[]} */ ...args) {
            const host = hostOf(args);
            if (host === null || isLoopbackHost(host)) return connect.apply(module, /** @type {any} */ (args));
            const socket = new net.Socket();
            const error = rejected(host);
            process.nextTick(() => socket.destroy(error));
            return socket;
        }));
        module.connect = guarded;
        if (module === net) net.createConnection = guarded;
    }
}
