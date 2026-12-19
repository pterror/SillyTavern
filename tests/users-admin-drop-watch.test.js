import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import storage from 'node-persist';
import { testTmpdir } from './util/temp-run-root.js';


/** @type {string} */
let dataRoot;
const cwd = process.cwd();
/** @type {import('node:http').Server} */
let server;
let base = '';
/** @type {typeof import('../src/user-stores.js')} */
let stores;

beforeAll(async () => {
    stores = await import('../src/user-stores.js');
    const engine = (await import('../engine/load.js')).loadEngine().binding;
    stores.setStoreEngine(() => engine);
    dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'users-admin-drop-'));
    globalThis.DATA_ROOT = dataRoot;
    await storage.init({ dir: path.join(dataRoot, '_storage'), ttl: false, expiredInterval: 0 });
    const { router } = await import('../src/endpoints/users-admin.js');
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = { profile: { handle: 'admin', admin: true } };
        next();
    });
    app.use('/api/users', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(async () => {
    process.chdir(cwd);
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await (await import('../src/endpoints/characters.js')).stopDroppedWatches();
    await stores.closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

/**
 * @param {string} url
 * @param {object} body
 */
const post = async (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** @param {() => Promise<boolean>} done */
async function until(done) {
    for (let i = 0; i < 200; i++) {
        if (await done()) return;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('timed out');
}

async function cardPng(/** @type {string} */ name) {
    const { write } = await import('../src/character-card-parser.js');
    const image = fs.readFileSync(path.join(cwd, '..', 'public', 'img', 'ai4.png'));
    return write(image, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, description: 'dropped in', first_mes: 'Hello.' } }));
}

describe('POST /api/users/create', () => {
    test('watches PNGs dropped into characters/ until /api/users/delete closes the user store', async () => {
        const codes = await import('../src/library-codes.js');
        const { getUserDirectories } = await import('../src/users.js');
        process.chdir(dataRoot);
        const created = await post('/api/users/create', { handle: 'newcomer', name: 'New' });
        process.chdir(cwd);
        expect(created.status).toBe(200);
        const directories = getUserDirectories('newcomer');
        fs.writeFileSync(path.join(directories.characters, 'Dropped.png'), await cardPng('Dropped'));
        const store = await stores.userStore(directories, 'newcomer');
        await until(async () => (await store.lib.ids(codes.TYPE.character, ['Dropped.png']))[0] !== null);

        expect((await post('/api/users/delete', { handle: 'newcomer' })).status).toBe(204);
        await expect(stores.userStore(directories, 'newcomer')).rejects.toBeInstanceOf(stores.UserStoreClosedError);
        fs.writeFileSync(path.join(directories.characters, 'After.png'), await cardPng('After'));
        await new Promise(resolve => setTimeout(resolve, 1200));
        stores.admitUserStore(directories);
        const reopened = await stores.userStore(directories, 'newcomer');
        expect((await reopened.lib.ids(codes.TYPE.character, ['After.png']))[0]).toBeNull();
    });
});
