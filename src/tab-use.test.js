import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../tests/util/temp-run-root.js';
import { TYPE } from './library-codes.js';
import { LAST_USED, flushTabUse, lastUsedTab, useTab } from './tab-use.js';
import { noteTabUse } from './request-session.js';

const stores = await import('./user-stores.js');
const { loadEngine } = await import('../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
after(() => stores.closeUserStores());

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
 * @param {Record<string, string>} headers
 * @param {{ root: string }} directories
 */
async function sent(headers, directories) {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const request = /** @type {any} */ ({ get: (/** @type {string} */ name) => lower[name.toLowerCase()], user: { directories, profile: { handle: user } } });
    let passed = false;
    await noteTabUse(request, /** @type {any} */ ({}), () => passed = true);
    assert.ok(passed);
}

test('a request makes its tab the one used last only when sent on its user\'s behalf', async () => {
    const directories = newDirectories();
    const { lib } = await stores.userStore(directories, user);
    await sent({ 'X-ST-Session': A, 'X-ST-Tab-Use': '1' }, directories);
    assert.equal(await lastUsedTab(lib), A);
    await sent({ 'X-ST-Session': B }, directories);
    await sent({ 'X-ST-Session': 'none', 'X-ST-Tab-Use': '1' }, directories);
    await sent({ 'X-ST-Tab-Use': '1' }, directories);
    assert.equal(await lastUsedTab(lib), A);
    await sent({ 'X-ST-Session': B, 'X-ST-Tab-Use': '1' }, directories);
    assert.equal(await lastUsedTab(lib), B);
});
