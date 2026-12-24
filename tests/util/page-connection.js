import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

import express from 'express';
import WebSocket from 'ws';
import { Link } from '../../packages/protocol/src/link.ts';
import { helloFrame, readFrame } from '../../packages/protocol/src/wire.ts';

export const CSRF = 'test-csrf-token';

/**
 * A server with the connection and the actions of `user`, for tests that need no other route.
 * @param {{ user: any }} user a fixture user (`converted-user.fixture.js`)
 * @param {(app: express.Express) => void} [first] adds middleware in front
 */
export async function connectionServer({ user }, first = () => {}) {
    const { connectionRouter, upgradeThrough } = await import('../../src/ui-connection.js');
    const { ui } = await import('../../src/ui-wiring.js');
    const app = express();
    first(app);
    app.use((/** @type {any} */ request, _response, next) => {
        request.user = user;
        request.session ??= { csrfToken: CSRF };
        next();
    });
    app.use('/api/ui/connection', connectionRouter);
    app.use('/api/ui', express.json(), ui.router);
    const server = http.createServer(app);
    server.on('upgrade', upgradeThrough(app));
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    return {
        port,
        async close() {
            for (const page of pages.splice(0)) page.cut();
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        },
    };
}

/** @type {{ cut(): void }[]} every page made, so that a server can close: it waits for its sockets */
const pages = [];

/**
 * A line in front of `port`. `bytes`: what the server sent through it. `stop`: nothing the server sends is read
 * anymore, until `start`.
 * @param {number} port
 */
export async function slowLine(port) {
    const line = { port: 0, bytes: 0, stop() {}, start() {}, close() {} };
    const server = net.createServer(page => {
        const up = net.connect(port, '127.0.0.1');
        page.pipe(up);
        up.on('data', data => {
            line.bytes += data.length;
            page.write(data);
        });
        for (const [one, other] of [[page, up], [up, page]]) {
            one.on('close', () => other.destroy());
            one.on('error', () => other.destroy());
        }
        line.stop = () => void up.pause();
        line.start = () => void up.resume();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    line.port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    line.close = () => void server.close();
    return line;
}

/**
 * Opens a socket to the connection and says hello.
 * @param {number} port
 * @param {{ session: string, tab?: string, csrf?: string, headers?: Record<string, string>, query?: string, protocol?: string, deflate?: boolean }} options
 */
export function pageAt(port, { session, tab = 'test-tab-1', csrf = CSRF, headers = {}, query = '', protocol = 'ws', deflate = true }) {
    /** @type {any[]} messages other than answers */
    const got = [];
    /** @type {Map<string, (answer: any) => void>} */
    const waiting = new Map();
    const receive = (/** @type {any} */ message) => {
        if (message?.type === 'answer') waiting.get(message.id)?.(message.answer);
        else got.push(message);
    };
    let link = new Link({ receive });
    /** @type {string | null} */
    let window = null;
    /** @type {WebSocket | null} */
    let socket = null;

    /** @returns {Promise<{ status: number } | import('../../packages/protocol/src/wire.ts').Welcome>} */
    const connect = () => new Promise((resolve, reject) => {
        const ws = new WebSocket(`${protocol}://127.0.0.1:${port}/api/ui/connection${query}`, { headers, perMessageDeflate: deflate, rejectUnauthorized: false });
        socket = ws;
        ws.binaryType = 'nodebuffer';
        let welcomed = false;
        ws.on('open', () => ws.send(helloFrame({ csrf, session, tab, device: null, resume: window === null ? null : { window, got: link.got } })));
        ws.on('unexpected-response', (_request, response) => resolve({ status: response.statusCode ?? 0 }));
        ws.on('close', code => {
            if (socket === ws) link.detach();
            resolve({ status: code });
        });
        ws.on('error', reject);
        ws.on('message', (data, isBinary) => {
            const frame = isBinary ? /** @type {Buffer} */ (data) : String(data);
            if (welcomed) return link.take(frame);
            welcomed = true;
            const welcome = /** @type {any} */ (readFrame(frame)).value;
            if (!welcome.held) {
                if (!welcome.resumed) link = new Link({ receive });
                window = welcome.window;
                link.attach({ send: each => ws.send(each) }, welcome.got);
            }
            resolve(welcome);
        });
    });

    const page = {
        got,
        connect,
        socket: () => /** @type {WebSocket} */ (socket),
        /**
         * @param {string} type
         * @param {unknown} payload
         * @param {{ id?: string, again?: true }} [as]
         * @returns {Promise<any>} the answer
         */
        act(type, payload, { id = randomUUID(), again } = {}) {
            return new Promise(resolve => {
                waiting.set(id, resolve);
                link.send({ id, session, type, payload, ...(again ? { again } : {}) }, { lane: session });
            });
        },
        /**
         * @param {(message: any) => boolean} match
         * @param {number} [within] ms
         * @returns {Promise<boolean>} whether such a message arrived
         */
        async gets(match, within = 4000) {
            for (let waited = 0; waited < within; waited += 25) {
                if (got.some(match)) return true;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            return false;
        },
        /** Drops the TCP connection. */
        cut() {
            link.detach();
            socket?.terminate();
            socket = null;
        },
        close: () => socket?.close(1000),
    };
    pages.push(page);
    return page;
}
