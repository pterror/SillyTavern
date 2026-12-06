import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import { afterAll, beforeAll, test } from 'bun:test';

import { getGlobalDispatcher, setGlobalDispatcher } from 'undici/index.js';

import { initOutgoingRequests } from './outgoing-requests.js';
import { fetchOutgoing } from './outgoing-fetch.js';
import { unguardedFetchOutgoing } from '../tests/util/outgoing-loopback-only.js';
import { forEachBodyText } from './util.js';

const original = getGlobalDispatcher();
/** @type {http.Server} */
let server;
let received = 0;
let port = 0;

beforeAll(async () => {
    server = http.createServer((_request, response) => {
        received++;
        response.end('reached');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
});

afterAll(async () => {
    setGlobalDispatcher(original);
    await new Promise(resolve => server.close(() => resolve(undefined)));
});

const UNRESOLVABLE = 'unresolvable.invalid';

/** @type {typeof dns.lookup} */
const resolve = /** @type {any} */ ((hostname, options, callback) => {
    if (hostname !== UNRESOLVABLE) return dns.lookup(hostname, options, callback);
    const error = Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname });
    process.nextTick(() => callback(error, undefined, undefined));
});

/**
 * @param {Partial<import('./outgoing-requests.js').PrivateRequestFilterSettings>} filter
 */
function filterOn(filter = {}) {
    initOutgoingRequests({
        resolve,
        enableKeepAlive: false,
        privateRequestFilter: { listen: false, enabled: true, privateAddressWhitelist: [], logBlocked: false, logAllowed: false, allowUnresolvedHosts: false, ...filter },
        requestProxy: { enabled: false, url: '', bypass: [] },
    });
}

/**
 * @param {string} url
 * @returns {Promise<Error & { code?: string }>} What the request failed with.
 */
async function rejection(url) {
    const error = await fetchOutgoing(url).then(() => null, (/** @type {any} */ e) => e);
    assert.ok(error, `${url} was reached`);
    return error;
}

test('blocks requests to private addresses with the filter on', async () => {
    filterOn();
    const before = received;
    assert.equal((await rejection(`http://127.0.0.1:${port}/`)).message, 'Blocked request to private IP address: 127.0.0.1');
    assert.match((await rejection(`http://localhost:${port}/`)).message, /^Blocked request to private IP address: /);
    assert.equal((await rejection(`http://[::1]:${port}/`)).message, 'Blocked request to private IP address: ::1');
    assert.equal(received, before, 'the private server got no request');
});

test('reaches a whitelisted private address', async () => {
    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    const response = await fetchOutgoing(`http://127.0.0.1:${port}/`);
    assert.equal(await response.text(), 'reached');
});

test('rejects an unresolvable host unless allowed', async () => {
    filterOn();
    const unresolved = async () => /** @type {Error & { code?: string }} */ (await unguardedFetchOutgoing(`http://${UNRESOLVABLE}/`).then(() => null, e => e));
    assert.match(String((await unresolved())?.message), /^Unable to resolve host: unresolvable\.invalid\./);
    filterOn({ allowUnresolvedHosts: true });
    assert.equal((await unresolved())?.code, 'ENOTFOUND', 'the resolver\'s own failure is what the request fails with');
});

test('reaches a private address with the filter off', async () => {
    initOutgoingRequests({
        enableKeepAlive: true,
        privateRequestFilter: { listen: false, enabled: false, privateAddressWhitelist: [], logBlocked: false, logAllowed: false, allowUnresolvedHosts: false },
        requestProxy: { enabled: false, url: '', bypass: [] },
    });
    const response = await fetchOutgoing(`http://127.0.0.1:${port}/`);
    assert.equal(await response.text(), 'reached');
});

test('reports why a fetchOutgoing() request failed', async () => {
    filterOn();
    const blocked = await fetchOutgoing(`http://127.0.0.1:${port}/`).then(() => null, (/** @type {Error} */ e) => e);
    assert.match(String(blocked?.message), /^Blocked request to private IP address: 127\.0\.0\.1$/);

    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    const closed = http.createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', () => resolve(undefined)));
    const closedPort = /** @type {import('node:net').AddressInfo} */ (closed.address()).port;
    await new Promise(resolve => closed.close(() => resolve(undefined)));
    const rejected = await fetchOutgoing(`http://127.0.0.1:${closedPort}/`).then(() => null, (/** @type {Error & { code?: string }} */ e) => e);
    assert.equal(rejected?.code, 'ECONNREFUSED');
});

test('reports a connection closed mid-reply for any body read', async () => {
    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    const cut = http.createServer((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.write('partial');
        setTimeout(() => response.socket?.destroy(), 20);
    });
    await new Promise(resolve => cut.listen(0, '127.0.0.1', () => resolve(undefined)));
    const cutPort = /** @type {import('node:net').AddressInfo} */ (cut.address()).port;
    try {
        const text = await (await fetchOutgoing(`http://127.0.0.1:${cutPort}/`)).text().then(() => null, (/** @type {Error} */ e) => e);
        assert.match(String(text?.message), /^The connection closed before the reply ended: /);
        const failure = await forEachBodyText(/** @type {ReadableStream<Uint8Array>} */ ((await fetchOutgoing(`http://127.0.0.1:${cutPort}/`)).body), () => {});
        assert.match(String(/** @type {Error} */ (failure)?.message), /^The connection closed before the reply ended: /);
    } finally {
        await new Promise(resolve => cut.close(() => resolve(undefined)));
    }
});

test('delivers a streamed body chunk by chunk', async () => {
    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    /** @type {(() => void)[]} */
    const sendNext = [];
    const streaming = http.createServer((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        let sent = 0;
        const send = () => {
            response.write(`data: ${sent}\n\n`);
            if (++sent === 3) response.end();
            else sendNext.push(send);
        };
        send();
    });
    await new Promise(resolve => streaming.listen(0, '127.0.0.1', () => resolve(undefined)));
    const streamingPort = /** @type {import('node:net').AddressInfo} */ (streaming.address()).port;
    try {
        const reader = /** @type {ReadableStream<Uint8Array>} */ ((await fetchOutgoing(`http://127.0.0.1:${streamingPort}/`)).body).getReader();
        const decoder = new TextDecoder();
        for (let n = 0; n < 3; n++) {
            const { value } = await reader.read();
            assert.equal(decoder.decode(value), `data: ${n}\n\n`, 'each chunk arrives before the server sends the next');
            sendNext.shift()?.();
        }
        assert.equal((await reader.read()).done, true);
    } finally {
        await new Promise(resolve => streaming.close(() => resolve(undefined)));
    }
});

test('closes the upstream connection when a request is aborted mid-reply', async () => {
    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    /** @type {Promise<void>} */
    let closed = new Promise(() => {});
    const endless = http.createServer((request, response) => {
        closed = new Promise(resolve => request.socket.once('close', () => resolve()));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('data: first\n\n');
    });
    await new Promise(resolve => endless.listen(0, '127.0.0.1', () => resolve(undefined)));
    const endlessPort = /** @type {import('node:net').AddressInfo} */ (endless.address()).port;
    try {
        const controller = new AbortController();
        const response = await fetchOutgoing(`http://127.0.0.1:${endlessPort}/`, { signal: controller.signal });
        const reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
        await reader.read();
        controller.abort();
        await closed;
        const failure = await reader.read().then(() => null, (/** @type {Error} */ e) => e);
        assert.ok(failure, 'the body read fails once aborted');
    } finally {
        endless.closeAllConnections();
        await new Promise(resolve => endless.close(() => resolve(undefined)));
    }
});

test('refuses a request to another machine that no test answers', async () => {
    const refused = await rejection('https://example.com/');
    assert.equal(refused.code, 'TEST_NOT_LOOPBACK');
});
