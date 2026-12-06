import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';

import { DIST_DIR, sourceKey } from './source-hash.js';
import { currentPlatform, nativeFileName, wasmFileName } from './platform.js';
import { ensureEngine, EngineFetchError } from './fetch.js';
import { loadEngine, EngineLoadError } from './load.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const key = sourceKey();
const platform = currentPlatform();
const nativeName = nativeFileName(key, platform);
const wasmName = wasmFileName(key);
const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-engine-test-'));
/** @type {Map<string, string>} */
const release = new Map();
/** @type {string[]} */
const requests = [];
let releaseBase = '';
const server = http.createServer((req, res) => {
    requests.push(req.url);
    const file = release.get(req.url);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200).end(fs.readFileSync(file));
});

beforeAll(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    // @ts-ignore
    releaseBase = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
});

function freshDist() {
    requests.length = 0;
    return fs.mkdtempSync(path.join(tmp, 'dist-'));
}

function publish() {
    release.set(`/engine-${key}/${nativeName}`, path.join(DIST_DIR, nativeName));
    release.set(`/engine-${key}/${wasmName}`, path.join(DIST_DIR, wasmName));
}

test('uses an existing file for the hash without fetching', async () => {
    const distDir = freshDist();
    fs.copyFileSync(path.join(DIST_DIR, wasmName), path.join(distDir, wasmName));
    assert.equal(await ensureEngine({ releaseBase, distDir }), path.join(distDir, wasmName));
    assert.deepEqual(requests, []);
});

test('fails with a message naming an unpublished hash when it cannot build here', async () => {
    release.clear();
    const distDir = freshDist();
    await assert.rejects(ensureEngine({ platform: null, releaseBase, distDir }), (error) => {
        assert.ok(error instanceof EngineFetchError);
        assert.match(error.message, new RegExp(`source hash ${key} has no release yet.*retry once CI has finished`));
        return true;
    });
    assert.deepEqual(fs.readdirSync(distDir), []);
});

test('fetches and loads the native build for the platform', async () => {
    publish();
    const distDir = freshDist();
    assert.equal(await ensureEngine({ releaseBase, distDir }), path.join(distDir, nativeName));
    assert.deepEqual(fs.readdirSync(distDir), [nativeName]);
    const engine = loadEngine({ distDir });
    assert.equal(engine.kind, 'native');
    assert.equal(engine.binding.ping(), 'st-engine');
});

test('fetches and loads the wasm when the platform has no native build', async () => {
    publish();
    const distDir = freshDist();
    assert.equal(await ensureEngine({ platform: null, releaseBase, distDir }), path.join(distDir, wasmName));
    assert.deepEqual(requests, [`/engine-${key}/${wasmName}`]);
    const engine = loadEngine({ platform: null, distDir });
    assert.equal(engine.kind, 'wasm');
    assert.equal(engine.binding.ping(), 'st-engine');
});

test('fetches the wasm when the release has no native build', async () => {
    publish();
    release.delete(`/engine-${key}/${nativeName}`);
    const distDir = freshDist();
    assert.equal(await ensureEngine({ releaseBase, distDir }), path.join(distDir, wasmName));
    assert.deepEqual(requests, [`/engine-${key}/${nativeName}`, `/engine-${key}/${wasmName}`]);
});

test('never uses another hash\'s file', async () => {
    release.clear();
    const distDir = freshDist();
    fs.copyFileSync(path.join(DIST_DIR, nativeName), path.join(distDir, nativeFileName('0000000000000000', platform)));
    fs.copyFileSync(path.join(DIST_DIR, wasmName), path.join(distDir, wasmFileName('0000000000000000')));
    await assert.rejects(ensureEngine({ platform: null, releaseBase, distDir }), EngineFetchError);
    assert.throws(() => loadEngine({ distDir }), EngineLoadError);
    assert.throws(() => loadEngine({ platform: null, distDir }), EngineLoadError);
});

test('removes other hashes\' files once this hash\'s file exists', async () => {
    publish();
    const old = '0000000000000000';
    for (const [fetchPlatform, distName] of [[platform, nativeName], [null, wasmName]]) {
        for (const present of [true, false]) {
            const distDir = freshDist();
            fs.writeFileSync(path.join(distDir, nativeFileName(old, platform)), '');
            fs.writeFileSync(path.join(distDir, wasmFileName(old)), '');
            fs.writeFileSync(path.join(distDir, 'unrelated.txt'), '');
            if (present) fs.copyFileSync(path.join(DIST_DIR, distName), path.join(distDir, distName));
            assert.equal(await ensureEngine({ platform: fetchPlatform, releaseBase, distDir }), path.join(distDir, distName));
            assert.deepEqual(fs.readdirSync(distDir).sort(), [distName, 'unrelated.txt'].sort());
        }
    }
});
