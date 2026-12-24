import { test, expect, beforeAll, afterAll } from 'bun:test';
import http from 'node:http';
import express from 'express';
import { compressionMiddleware } from '../src/middleware/compression.js';

/** @type {import('node:http').Server} */
let server;

beforeAll(async () => {
    const app = express();
    app.use(compressionMiddleware);
    app.get('/events', (_request, response) => {
        response.setHeader('Content-Type', 'text/event-stream');
        response.write('data: {}\n\n');
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

test('an event stream reaches a gzip client while it is still open', async () => {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const request = http.get(`http://127.0.0.1:${port}/events`, { headers: { 'Accept-Encoding': 'gzip' } });
    try {
        const arrived = new Promise((resolve, reject) => {
            request.once('error', reject);
            request.once('response', response => response.once('data', chunk => resolve(String(chunk))));
        });
        const late = new Promise(resolve => setTimeout(() => resolve('nothing'), 1000));
        expect(await Promise.race([arrived, late])).toBe('data: {}\n\n');
    } finally {
        request.destroy();
    }
});
