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
        const answer = { data: [{ id: 'm1' }, { id: 'm2', context_length: 9000 }] };
        assert.deepEqual({ ...checked, answer: checked.answer?.body }, { ok: true, model: 'm2', models: answer.data, error: null, notes: [], answer, context: null });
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
        assert.deepEqual(await checkConnection(directories, connectionOf({}), namesOf), { ok: false, model: null, models: [], error: 'No service is chosen.', notes: [], answer: null, context: null });
    } finally {
        await backend.close();
    }
});

test('a service without a status check is connected by a chosen key, and a reverse proxy is noted', async () => {
    const keyless = await checkConnection(directories, connectionOf({ 'connection/type': 'claude' }), namesOf);
    assert.deepEqual([keyless.ok, keyless.error], [false, 'No API key is chosen.']);
    const keyed = await checkConnection(directories, connectionOf({ 'connection/type': 'claude', 'connection/secret': 'some-id', 'connection/model': 'claude-x' }), namesOf);
    assert.equal(keyed.ok, true);
    assert.equal(keyed.model, 'claude-x');
    assert.match(keyed.notes[0], /no status check/);
    const proxied = await checkConnection(directories, connectionOf({ 'connection/type': 'claude', 'connection/url': 'http://127.0.0.1:9/proxy' }), namesOf);
    assert.equal(proxied.ok, true, 'a reverse proxy stands in for the key');
    assert.ok(proxied.notes.some(note => /reverse proxy/.test(note)));
});

test('an OpenAI-compatible chat check that fails still connects, with the failure as a note', async () => {
    const backend = await serve(() => ({ error: true }), 500);
    try {
        const connection = connectionOf({ 'connection/type': 'openai_compatible', 'connection/mode': 'chat', 'connection/url': `${backend.url}/v1` });
        const checked = await checkConnection(directories, connection, async () => /** @type {any} */ ({}));
        assert.equal(checked.ok, true);
        assert.equal(checked.notes.length, 1);
    } finally {
        await backend.close();
    }
});

test('the proxy password is sent instead of the API key while a reverse proxy is set', () => {
    const values = { 'connection/type': 'openai', 'connection/secret': 'key-id', 'connection/proxy_password': 'proxy-id' };
    assert.equal(connectionOf(values).secret, 'key-id', 'no proxy address');
    assert.equal(connectionOf({ ...values, 'connection/url': 'http://proxy/v1' }).secret, 'proxy-id');
    assert.equal(connectionOf({ ...values, 'connection/type': 'openai_compatible', 'connection/url': 'http://own/v1' }).secret, 'key-id', 'a type whose address is its own server');
});

test('a llama.cpp check gives the context size the server reports', async () => {
    const backend = await serve(url => (url.startsWith('/props') ? { default_generation_settings: { n_ctx: 16384 }, chat_template: '' } : url.startsWith('/health') ? { status: 'ok' } : { data: [{ id: 'q' }] }));
    try {
        const checked = await checkConnection(directories, connectionOf({ 'connection/type': 'llamacpp', 'connection/url': backend.url }), namesOf);
        assert.equal(checked.ok, true);
        assert.equal(checked.context, 16384);
        const vllm = await checkConnection(directories, connectionOf({ 'connection/type': 'vllm', 'connection/url': backend.url }), namesOf);
        assert.equal(vllm.context, null, 'only SERVER_CONTEXT_TYPES report one');
    } finally {
        await backend.close();
    }
});
