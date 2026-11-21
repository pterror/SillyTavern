import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import { after, before, test } from 'node:test';

import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';

import { initOutgoingRequests } from './outgoing-requests.js';
import { fetchOutgoing } from './outgoing-fetch.js';
import { forEachBodyText } from './util.js';

const original = getGlobalDispatcher();
/** @type {http.Server} */
let server;
let received = 0;
let port = 0;

before(async () => {
    server = http.createServer((_request, response) => {
        received++;
        response.end('reached');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
});

after(async () => {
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
 * @returns {Promise<string>} The reason the request failed.
 */
async function refusal(url) {
    const error = await fetch(url).then(() => null, (/** @type {any} */ e) => e);
    assert.ok(error, `${url} was reached`);
    return String(error.cause?.message ?? error.message);
}

test('with the filter on, global fetch never reaches a private address', async () => {
    filterOn();
    const before = received;
    assert.match(await refusal(`http://127.0.0.1:${port}/`), /Blocked request to private IP address: 127\.0\.0\.1/);
    assert.match(await refusal(`http://localhost:${port}/`), /Blocked request to private IP address/);
    assert.match(await refusal(`http://[::1]:${port}/`), /Blocked request to private IP address: ::1/);
    assert.equal(received, before, 'the private server got no request');
});

test('a whitelisted private address is reached', async () => {
    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    const response = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(await response.text(), 'reached');
});

test('an unresolvable host is refused unless allowed', async () => {
    filterOn();
    assert.match(await refusal(`http://${UNRESOLVABLE}/`), /Unable to resolve host: unresolvable\.invalid/);
    filterOn({ allowUnresolvedHosts: true });
    const passedThrough = await refusal(`http://${UNRESOLVABLE}/`);
    assert.doesNotMatch(passedThrough, /Unable to resolve host/);
    assert.match(passedThrough, /ENOTFOUND/, 'the resolver\'s own failure is what the request fails with');
});

test('with the filter off, a private address is reached', async () => {
    initOutgoingRequests({
        enableKeepAlive: true,
        privateRequestFilter: { listen: false, enabled: false, privateAddressWhitelist: [], logBlocked: false, logAllowed: false, allowUnresolvedHosts: false },
        requestProxy: { enabled: false, url: '', bypass: [] },
    });
    const response = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(await response.text(), 'reached');
});

test('fetchOutgoing() says why a request failed', async () => {
    filterOn();
    const blocked = await fetchOutgoing(`http://127.0.0.1:${port}/`).then(() => null, (/** @type {Error} */ e) => e);
    assert.match(String(blocked?.message), /^Blocked request to private IP address: 127\.0\.0\.1$/);

    filterOn({ privateAddressWhitelist: ['127.0.0.0/8'] });
    const closed = http.createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', () => resolve(undefined)));
    const closedPort = /** @type {import('node:net').AddressInfo} */ (closed.address()).port;
    await new Promise(resolve => closed.close(() => resolve(undefined)));
    const refused = await fetchOutgoing(`http://127.0.0.1:${closedPort}/`).then(() => null, (/** @type {Error & { code?: string }} */ e) => e);
    assert.match(String(refused?.message), /^Connection refused: /);
    assert.equal(refused?.code, 'ECONNREFUSED');
});

test('a connection that closes mid-reply is reported as that, whichever way the body is read', async () => {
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
