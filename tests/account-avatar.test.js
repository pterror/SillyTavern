import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import storage from 'node-persist';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {string} */
let dataRoot;
/** @type {import('node:http').Server} */
let server;
let base = '';
/** @type {typeof import('../src/user-stores.js')} */
let stores;
/** @type {typeof import('../src/users.js')} */
let users;
/** @type {typeof import('../src/image-identity.js')} */
let identity;

/**
 * @param {number} w
 * @param {number} h
 */
async function png(w, h) {
    const { Jimp } = await import('../src/jimp.js');
    return Buffer.from(await new Jimp({ width: w, height: h, color: 0x3366ccff }).getBuffer('image/png'));
}

/**
 * @param {Buffer} image
 */
const dataUrl = image => `data:image/png;base64,${image.toString('base64')}`;

/**
 * @param {string} handle
 */
async function account(handle) {
    await storage.setItem(users.toKey(handle), { handle, name: handle, created: Date.now(), password: '', salt: '', enabled: true, admin: false });
    for (const dir of Object.values(users.getUserDirectories(handle))) fs.mkdirSync(dir, { recursive: true });
}

/**
 * @param {string} as
 * @param {string} url
 * @param {object} [body]
 */
const post = (as, url, body = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-as': as }, body: JSON.stringify(body) });

/**
 * @param {string} as
 * @param {string} url
 */
async function get(as, url) {
    const response = await fetch(base + url, { headers: as ? { 'x-as': as } : {} });
    return { status: response.status, type: response.headers.get('content-type'), bytes: Buffer.from(await response.arrayBuffer()) };
}

/**
 * @param {string} handle
 */
async function listed(handle) {
    return /** @type {import('../src/users.js').UserViewModel[]} */ (await (await post('', '/api/users/list')).json()).find(u => u.handle === handle);
}

beforeAll(async () => {
    stores = await import('../src/user-stores.js');
    const engine = (await import('../engine/load.js')).loadEngine().binding;
    stores.setStoreEngine(() => engine);
    dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'account-avatar-'));
    globalThis.DATA_ROOT = dataRoot;
    await storage.init({ dir: path.join(dataRoot, '_storage'), ttl: false, expiredInterval: 0 });
    users = await import('../src/users.js');
    identity = await import('../src/image-identity.js');
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use(async (/** @type {any} */ req, _res, next) => {
        const handle = req.headers['x-as'];
        const profile = typeof handle === 'string' ? await storage.getItem(users.toKey(handle)) : null;
        if (profile) req.user = { profile, directories: users.getUserDirectories(handle) };
        next();
    });
    app.use('/api/users', (await import('../src/endpoints/users-public.js')).router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await stores.closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

describe('/api/users avatar', () => {
    test('list: moves a data URL avatar from storage to the account image, uncropped', async () => {
        await account('carol');
        const image = await png(90, 90);
        await storage.setItem(users.toAvatarKey('carol'), dataUrl(image));

        const shown = await listed('carol');
        expect(shown?.avatar).toBe(`/api/users/avatar/carol/s${identity.stillHash(image)}.c120x120.full.webp`);
        expect(shown?.avatar_custom).toBe(true);
        expect(await storage.getItem(users.toAvatarKey('carol'))).toBeUndefined();
        expect((await get('', String(shown?.avatar))).status).toBe(200);
    });

    test('list: shows whom the user plays, uncropped, without an account avatar', async () => {
        await account('dave');
        const directories = users.getUserDirectories('dave');
        const image = await png(40, 60);
        const store = await stores.userStore(directories, 'dave');
        const { characterIn, writeCardWithImage } = await import('./converted-user.fixture.js');
        await writeCardWithImage({ directories, store }, 'face.png', JSON.stringify({ name: 'Face', data: { name: 'Face' } }), image);
        const { openSettingsDocument } = await import('../src/settings-document.js');
        const { settingsDocumentOf } = await import('../src/settings-documents.js');
        await openSettingsDocument(directories, 'dave');
        await settingsDocumentOf(directories).statePlace({ level: 'user' }, { set: { persona: await characterIn(store, 'face.png') } }, { actor: null });

        const shown = await listed('dave');
        expect(shown?.avatar).toBe(`/api/users/avatar/dave/s${identity.stillHash(image)}.c120x120.full.webp`);
        expect(shown?.avatar_custom).toBe(false);
        expect(shown?.avatar_crop).toBeNull();
        expect((await get('', String(shown?.avatar))).status).toBe(200);
    });

    test('avatar: 404 for an unknown account', async () => {
        expect((await get('', '/api/users/avatar/nobody/s0000000000000000000000000000000000000000000000000000000000000000.c120x120.full.webp')).status).toBe(404);
    });
});
