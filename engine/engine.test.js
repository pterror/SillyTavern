import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';

import { DIST_DIR, sourceKey } from './source-hash.js';
import { currentPlatform, libraryFileName } from './platform.js';
import { ensureEngine, EngineFetchError } from './fetch.js';
import { loadEngine, EngineLoadError } from './load.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const key = sourceKey();
const platform = currentPlatform();
const libraryName = libraryFileName(key, platform);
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
    release.set(`/engine-${key}/${libraryName}`, path.join(DIST_DIR, libraryName));
}

test('uses an existing file for the hash without fetching', async () => {
    const distDir = freshDist();
    fs.copyFileSync(path.join(DIST_DIR, libraryName), path.join(distDir, libraryName));
    assert.equal(await ensureEngine({ releaseBase, distDir }), path.join(distDir, libraryName));
    assert.deepEqual(requests, []);
});

test('fails with a message naming an unpublished hash when it cannot build here', async () => {
    release.clear();
    const distDir = freshDist();
    await assert.rejects(ensureEngine({ platform: 'no-such-platform', releaseBase, distDir }), (error) => {
        assert.ok(error instanceof EngineFetchError);
        assert.match(error.message, new RegExp(`source hash ${key} has no release yet.*retry once CI has finished`));
        return true;
    });
    assert.deepEqual(fs.readdirSync(distDir), []);
});

test('says so on a machine that it isn\'t built for', async () => {
    const distDir = freshDist();
    await assert.rejects(ensureEngine({ platform: null, releaseBase, distDir }), EngineFetchError);
    assert.throws(() => loadEngine({ platform: null, distDir }), EngineLoadError);
    assert.deepEqual(requests, []);
});

test('fetches and loads the build for the platform', async () => {
    publish();
    const distDir = freshDist();
    assert.equal(await ensureEngine({ releaseBase, distDir }), path.join(distDir, libraryName));
    assert.deepEqual(fs.readdirSync(distDir), [libraryName]);
    assert.ok(loadEngine({ distDir }).binding.memoryCommitted() > 0);
});

test('never loads another hash\'s file', () => {
    release.clear();
    const distDir = freshDist();
    fs.copyFileSync(path.join(DIST_DIR, libraryName), path.join(distDir, libraryFileName('0000000000000000', platform)));
    assert.throws(() => loadEngine({ distDir }), EngineLoadError);
});

test('keeps the builds used last, so that an earlier version starts without a network', async () => {
    publish();
    for (const present of [true, false]) {
        const distDir = freshDist();
        const others = Array.from({ length: 7 }, (_, i) => libraryFileName(String(i).padStart(16, '0'), platform));
        others.forEach((name, i) => {
            fs.writeFileSync(path.join(distDir, name), '');
            fs.utimesSync(path.join(distDir, name), 1000 + i, 1000 + i);
        });
        fs.writeFileSync(path.join(distDir, 'unrelated.txt'), '');
        if (present) fs.copyFileSync(path.join(DIST_DIR, libraryName), path.join(distDir, libraryName));
        assert.equal(await ensureEngine({ releaseBase, distDir }), path.join(distDir, libraryName));
        assert.deepEqual(fs.readdirSync(distDir).sort(), [...others.slice(2), libraryName, 'unrelated.txt'].sort());
    }
});
