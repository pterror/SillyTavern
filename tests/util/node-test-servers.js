import http from 'node:http';
import { after } from 'node:test';

if (process.env.NODE_TEST_CONTEXT) {
    /** @type {Set<http.Server>} */
    const servers = new Set();
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function (...args) {
        servers.add(this);
        this.once('close', () => servers.delete(this));
        // A closed server keeps a connection open that has no reply in progress, until its client closes it (undici
        // keeps one for its keep-alive timeout, or opens one ahead of a request), and that holds the test's process
        // open.
        /** @type {Map<import('node:net').Socket, number>} */
        const replying = new Map();
        const closeIfIdle = (/** @type {import('node:net').Socket} */ socket) => {
            if (!this.listening && !replying.get(socket)) socket.destroy();
        };
        this.on('connection', socket => {
            replying.set(socket, 0);
            socket.once('close', () => replying.delete(socket));
        });
        this.on('request', (request, response) => {
            const { socket } = request;
            replying.set(socket, (replying.get(socket) ?? 0) + 1);
            response.once('close', () => {
                if (!replying.has(socket)) return;
                replying.set(socket, /** @type {number} */ (replying.get(socket)) - 1);
                setImmediate(() => closeIfIdle(socket));
            });
        });
        const close = this.close;
        this.close = function (...closeArgs) {
            const result = close.apply(this, closeArgs);
            replying.forEach((_count, socket) => closeIfIdle(socket));
            return result;
        };
        return listen.apply(this, args);
    };
    after(() => Promise.all([...servers].map(server => new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve(undefined));
    }))));
}
