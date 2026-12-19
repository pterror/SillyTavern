import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

/**
 * Restricts e2e servers to loopback so no test reaches a real service. Loaded into each e2e server with `--import`
 * (`e2e-st-server.js`). Refuses non-loopback targets before any lookup or connection (fetchOutgoing, `dns.lookup`,
 * `net.connect`, `tls.connect`) and appends each refused target to `ST_E2E_REJECTED_LOG`, which fails the test
 * (`frontend/fixtures.js`); the page's own refused requests are logged there too. AI Horde, the default API that new
 * accounts and the page's status check query, is answered by a stand-in that isn't logged: one text model
 * (`HORDE_MODEL`), every generation answered with `HORDE_REPLY`. Horde routes the stand-in doesn't serve are refused
 * like any other. Tests that need other replies use a local mock.
 */

/**
 * @param {string} host a host name or address, IPv6 ones bracketed or not
 * @returns {boolean} whether it is a loopback host
 */
export function isLoopbackHost(host) {
    const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
    return bare === 'localhost' || bare === '::1' || /^127(\.\d{1,3}){3}$/.test(bare) || bare === '::ffff:127.0.0.1';
}

/**
 * @param {URL} url
 * @returns {boolean} whether it is an http(s)/ws(s) URL with a non-loopback host
 */
export function leavesMachine(url) {
    return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && !isLoopbackHost(url.hostname);
}

const REJECTED_CODE = 'E2E_NOT_LOOPBACK';

const log = process.env.ST_E2E_REJECTED_LOG;

/** The only text model the Horde stand-in serves */
export const HORDE_MODEL = 'e2e/Horde-Model';

const HORDE_ANSWERS = Object.freeze({
    'https://aihorde.net/api/v2/status/heartbeat': { message: 'OK' },
    'https://aihorde.net/api/v2/status/models?type=text': [{ name: HORDE_MODEL, count: 1, performance: 10, queued: 0, jobs: 0, eta: 0, type: 'text' }],
    'https://aihorde.net/api/v2/workers?type=text': [{ name: 'e2e worker', id: 'e2e-worker', type: 'text', online: true, trusted: true, models: [HORDE_MODEL], max_context_length: 4096, max_length: 512, performance: '10 tokens per second' }],
    'https://raw.githubusercontent.com/db0/AI-Horde-text-model-reference/main/db.json': {},
});

/** Text of every Horde stand-in generation */
export const HORDE_REPLY = 'A reply from the e2e Horde.';

const HORDE_JOB = 'e2e-horde-job';
const HORDE_JOB_STATUS = `https://aihorde.net/api/v2/generate/text/status/${HORDE_JOB}`;

/**
 * @param {URL} url
 * @param {RequestInit | undefined} init
 * @returns {Response | null} the stand-in's response for heartbeat, models, workers and text generation (done at
 *   the first status check); null for other requests
 */
function hordeAnswer(url, init) {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && url.href === 'https://aihorde.net/api/v2/generate/text/async') return Response.json({ id: HORDE_JOB, kudos: 0 }, { status: 202 });
    if (method === 'GET' && url.href === HORDE_JOB_STATUS) {
        return Response.json({ done: true, faulted: false, is_possible: true, finished: 1, processing: 0, waiting: 0, generations: [{ text: HORDE_REPLY, model: HORDE_MODEL, worker_name: 'e2e worker' }] });
    }
    if (method === 'DELETE' && url.href === HORDE_JOB_STATUS) return Response.json({});
    if (method !== 'GET' || !Object.hasOwn(HORDE_ANSWERS, url.href)) return null;
    return Response.json(HORDE_ANSWERS[/** @type {keyof typeof HORDE_ANSWERS} */ (url.href)]);
}

/** @param {string} target */
function rejected(target) {
    if (log) fs.appendFileSync(log, `${target}\n`);
    return Object.assign(new Error(`Refused outgoing request to ${target}: e2e servers allow loopback hosts only`), { code: REJECTED_CODE });
}

if (log) {
    const { mockOutgoing } = await import('./util/outgoing-mock.js');
    await mockOutgoing(async (input, init, next) => {
        const url = new URL(input);
        const horde = hordeAnswer(url, init);
        if (horde) return horde;
        if (leavesMachine(url)) throw rejected(url.origin);
        return next(input, init);
    });

    /**
     * @param {unknown[]} args arguments of net.connect or tls.connect
     * @returns {string | null} the target host; null for a local socket path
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
     * @returns {NodeJS.ErrnoException | null} the rejection; null for loopback hosts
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
