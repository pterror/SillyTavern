import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import './fetch-patch.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { checkConnection } = await import('./connection-check.js');
const { connectionOf } = await import('./connection.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'connection-check-test-'));
const directories = /** @type {any} */ ({ root, backups: root });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const namesOf = async () => /** @type {any} */ ({});

/** Fake backend answering `answer(path)` as JSON with `status`. */
async function serve(/** @type {(path: string) => unknown} */ answer, status = 200) {
    const server = http.createServer((req, res) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answer(String(req.url))));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    return { url: `http://127.0.0.1:${port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

test('a chat completion check gives the model list and the chosen model', async () => {
    const backend = await serve(() => ({ data: [{ id: 'm1' }, { id: 'm2', context_length: 9000 }] }));
    try {
        const connection = connectionOf({ 'connection/type': 'openai_compatible', 'connection/mode': 'chat', 'connection/url': `${backend.url}/v1`, 'connection/model': 'm2' });
        const checked = await checkConnection(directories, connection, namesOf);
        assert.deepEqual(checked, { ok: true, model: 'm2', models: [{ id: 'm1' }, { id: 'm2', context_length: 9000 }], error: null });
    } finally {
        await backend.close();
    }
});

test('a text completion check gives the loaded model', async () => {
    const backend = await serve(url => (url.startsWith('/v1/models') ? { data: [{ id: 'loaded' }] } : {}));
    try {
        const connection = connectionOf({ 'connection/type': 'vllm', 'connection/url': backend.url });
        const checked = await checkConnection(directories, connection, namesOf);
        assert.equal(checked.ok, true);
        assert.equal(checked.model, 'loaded');
        assert.deepEqual(checked.models.map(model => model.id), ['loaded']);
    } finally {
        await backend.close();
    }
});

test('a failed check says why', async () => {
    const backend = await serve(() => ({ error: true }), 500);
    try {
        const connection = connectionOf({ 'connection/type': 'vllm', 'connection/url': backend.url });
        const checked = await checkConnection(directories, connection, namesOf);
        assert.equal(checked.ok, false);
        assert.equal(typeof checked.error, 'string');
        assert.deepEqual(await checkConnection(directories, connectionOf({}), namesOf), { ok: false, model: null, models: [], error: 'No service is chosen.' });
    } finally {
        await backend.close();
    }
});
