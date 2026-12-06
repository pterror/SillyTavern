import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../tests/util/temp-run-root.js';
import { TYPE } from './library-codes.js';
import { LAST_USED, flushTabUse, lastUsedTab, useTab } from './tab-use.js';
import express from 'express';
import { router as tabUseRouter } from './endpoints/tab-use.js';

const stores = await import('./user-stores.js');
const { loadEngine } = await import('../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
afterAll(() => stores.closeUserStores());

const user = 'u';
const A = '0190a1b2-0000-7000-8000-00000000000a';
const B = '0190a1b2-0000-7000-8000-00000000000b';
const C = '0190a1b2-0000-7000-8000-00000000000c';

function newDirectories() {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-tab-use-test-'));
    const directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), root, files: path.join(root, 'user', 'files') };
    for (const dir of [directories.characters, directories.chats, directories.files]) fs.mkdirSync(dir, { recursive: true });
    return directories;
}

/** @param {any} lib */
async function recorded(lib) {
    const json = (await lib.entity(TYPE.tabUse, LAST_USED.key))?.values.find((/** @type {any} */ v) => v.field === LAST_USED.field)?.json;
    return json === undefined ? null : JSON.parse(json);
}

/**
 * Counts the store's commits that write the record of use.
 * @param {any} lib
 */
function countUseWrites(lib) {
    const counted = { writes: 0 };
    const commit = lib.store.commit.bind(lib.store);
    lib.store.commit = (/** @type {any[]} */ records, /** @type {any[]} */ ...rest) => {
        if (records.some(r => r.kind === 'jsonValue' && r.field === LAST_USED.field)) counted.writes++;
        return commit(records, ...rest);
    };
    return counted;
}

test('a use is seen at once, and a burst of uses is one write of the last', async () => {
    const store = await stores.userStore(newDirectories(), user);
    const counted = countUseWrites(store.lib);
    useTab(store.lib, A);
    useTab(store.lib, B);
    useTab(store.lib, A);
    useTab(store.lib, C);
    assert.equal(await lastUsedTab(store.lib), C);
    assert.equal(await recorded(store.lib), null);
    await flushTabUse(store.lib);
    assert.equal(await recorded(store.lib), C);
    assert.equal(counted.writes, 1);

    useTab(store.lib, C);
    await flushTabUse(store.lib);
    assert.equal(counted.writes, 1);
});

test('the tab used last outlasts its store closing, as a server stopping closes it', async () => {
    const directories = newDirectories();
    const store = await stores.userStore(directories, user);
    useTab(store.lib, A);
    useTab(store.lib, B);
    await stores.closeUserStore(directories);
    stores.admitUserStore(directories);
    const reopened = await stores.userStore(directories, user);
    assert.notEqual(reopened.lib, store.lib);
    assert.equal(await lastUsedTab(reopened.lib), B);
});

/**
 * Reports the use of `session`'s tab, as a page does.
 * @param {{ root: string }} directories
 * @param {string | null} session
 */
async function reported(directories, session) {
    const app = express();
    app.use((request, _response, next) => {
        /** @type {any} */ (request).user = { directories, profile: { handle: user } };
        next();
    });
    app.use('/api/tab', tabUseRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
        const response = await fetch(`http://127.0.0.1:${port}/api/tab/used`, { method: 'POST', headers: session === null ? {} : { 'X-ST-Session': session } });
        return response.status;
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

test('a report of the user acting in a tab makes it the one used last', async () => {
    const directories = newDirectories();
    const { lib } = await stores.userStore(directories, user);
    assert.equal(await reported(directories, A), 204);
    assert.equal(await lastUsedTab(lib), A);
    assert.equal(await reported(directories, B), 204);
    assert.equal(await lastUsedTab(lib), B);
    assert.equal(await reported(directories, 'none'), 400);
    assert.equal(await reported(directories, null), 400);
    assert.equal(await lastUsedTab(lib), B);
});
