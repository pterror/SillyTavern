/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, afterEach, jest } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';


/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;
/** @type {typeof import('../src/endpoints/characters.js')} */
let characters;
/** @type {typeof import('../src/library-codes.js')} */
let codes;
/** @type {import('node:http').Server} */
let server;
let base = '';
/** @type {ReturnType<typeof import('../src/endpoints/characters.js').watchDroppedCharacters>[]} */
const watches = [];

beforeAll(async () => {
    user = await (await import('./converted-user.fixture.js')).convertedUser('characters-drop-');
    characters = await import('../src/endpoints/characters.js');
    codes = await import('../src/library-codes.js');
    const app = express();
    app.use(express.json());
    app.use((/** @type {any} */ req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', characters.router);
    app.get('/ping', (_req, res) => res.send('pong'));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterEach(async () => {
    await Promise.all(watches.splice(0).map(w => w.close()));
});

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

/** @param {string} name */
async function cardPng(name) {
    const { write } = await import('../src/character-card-parser.js');
    const image = fs.readFileSync(path.join(process.cwd(), '..', 'public', 'img', 'ai4.png'));
    const card = { spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, description: 'dropped in', first_mes: 'Hello.' } };
    return write(image, JSON.stringify(card));
}

/** @param {string[]} avatars */
const toBin = async avatar => {
    const id = BigInt(await (await import('./converted-user.fixture.js')).characterIn(user.store, avatar));
    await (await import('../src/bin.js')).deleteCharacters(user.store, user.directories, [id], { along: {}, actor: { user: 'u', session: null } });
};

const present = async avatars => (await user.store.lib.ids(codes.TYPE.character, avatars)).map(id => id !== null);

const watch = (quietMs = 50) => {
    const w = characters.watchDroppedCharacters(user.directories, quietMs);
    watches.push(w);
    return w;
};

/** @param {() => Promise<boolean>} done */
async function until(done) {
    for (let i = 0; i < 200; i++) {
        if (await done()) return;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('timed out');
}

describe('PNGs dropped into characters/', () => {
    test('imports existing files on the first pass and skips converted ones', async () => {
        await toBin('Bob.png');
        fs.writeFileSync(path.join(user.directories.characters, 'Early.png'), await cardPng('Early'));
        const w = watch();
        await w.first;
        expect(await present(['Early.png', 'Bob.png'])).toEqual([true, false]);
    });

    test('imports files dropped while running without a rescan', async () => {
        const w = watch();
        await w.first;
        fs.writeFileSync(path.join(user.directories.characters, 'Late.png'), await cardPng('Late'));
        await until(async () => (await present(['Late.png']))[0]);
        fs.writeFileSync(path.join(user.directories.characters, 'Bob.png'), await cardPng('Bob again'));
        await until(async () => (await present(['Bob.png']))[0]);
        expect(await present(['Late.png', 'Bob.png'])).toEqual([true, true]);
    });

    test('skips a converted file touched without a change', async () => {
        await toBin('Cara.png');
        const w = watch();
        await w.first;
        const file = path.join(user.directories.characters, 'Cara.png');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        fs.renameSync(file, `${file}.away`);
        fs.renameSync(`${file}.away`, file);
        await new Promise(resolve => setTimeout(resolve, 300));
        await w.idle();
        const warned = warn.mock.calls.flat().map(String).join(' ');
        warn.mockRestore();
        expect(warned).not.toContain('Cara.png');
        expect(await present(['Cara.png'])).toEqual([false]);
    });

    test('yields to a concurrent request between batches', async () => {
        const png = await cardPng('Many');
        for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(user.directories.characters, `Many${i}.png`), png);
        const w = watch();
        let passDone = false;
        w.first.then(() => { passDone = true; });
        const started = Date.now();
        let respondedWhilePassing = false;
        while (!passDone && Date.now() - started < 60000) {
            const res = await fetch(`${base}/ping`);
            await res.arrayBuffer();
            if (!passDone) respondedWhilePassing = true;
            if (respondedWhilePassing) break;
        }
        expect(respondedWhilePassing).toBe(true);
        await w.first;
        expect((await present(Array.from({ length: 250 }, (_, i) => `Many${i}.png`))).every(Boolean)).toBe(true);
    }, 70000);
});
