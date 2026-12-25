/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';

import { TYPE } from '../src/library-codes.js';
import { characterIn, emptyUser } from './converted-user.fixture.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {
    const { router } = await import('../src/endpoints/characters.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await emptyUser('st-characters-find-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @returns {Promise<{ status: number, body: any }>} */
async function find(body) {
    const response = await fetch(`${baseUrl}/api/characters/find`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed };
}

/** What is found, by the characters' pictures. */
async function found(body) {
    const { ids, capped } = (await find(body)).body;
    return { ids: await user.store.lib.avatars(ids.map(BigInt)), capped };
}

/**
 * @param {string} avatar
 * @param {string} tagId
 */
const tag = async (avatar, tagId) => user.store.lib.tags.assign(BigInt(await characterIn(user.store, avatar)), tagId);

/**
 * @param {string} avatar
 * @param {string} name
 */
async function seedCharacter(avatar, name) {
    const cardJson = JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
    await user.store.lib.writeCard({ avatar }, cardJson);
}

/**
 * @param {string} id
 * @param {string} name
 */
async function seedTag(id, name) {
    await user.store.lib.tags.create({ id, name });
}

describe('POST /api/characters/find', () => {
    test('prefers an avatar key with or without .png', async () => {
        await seedCharacter('alice.png', 'Bob');
        await seedCharacter('bob.png', 'Alice');

        expect(await found({ name: 'alice.png' })).toEqual({ ids: ['alice.png'], capped: false });
        expect(await found({ name: 'alice' })).toEqual({ ids: ['alice.png'], capped: false });
        expect(await found({ name: 'alice', allowAvatar: false })).toEqual({ ids: ['bob.png'], capped: false });
    });

    test('matches a name ignoring case and accents', async () => {
        await seedCharacter('c.png', 'Zoé');
        await seedCharacter('a.png', 'zoe');
        await seedCharacter('b.png', 'ZOE');
        await seedCharacter('d.png', 'Zoey');

        expect(await found({ name: 'Zoe' })).toEqual({ ids: ['c.png', 'a.png'], capped: false });
        expect(await found({ name: 'Zoé', insensitive: false })).toEqual({ ids: ['c.png'], capped: false });
        expect(await found({ name: 'Nobody' })).toEqual({ ids: [], capped: false });
    });

    test('requires every named tag by exact name', async () => {
        await seedCharacter('a.png', 'Sam');
        await seedCharacter('b.png', 'Sam');
        await seedTag('t1', 'Hero');
        await seedTag('t2', 'Tall');
        await seedTag('t3', 'hero');
        await tag('a.png', 't3');
        await tag('b.png', 't1');
        await tag('b.png', 't2');

        expect(await found({ name: 'Sam', tags: ['Hero'] })).toEqual({ ids: ['b.png'], capped: false });
        expect(await found({ name: 'Sam', tags: ['Hero', 'Tall'] })).toEqual({ ids: ['b.png'], capped: false });
        expect(await found({ name: 'Sam', tags: ['hero', 'Tall'] })).toEqual({ ids: [], capped: false });
        expect(await found({ tags: ['Tall'] })).toEqual({ ids: ['b.png'], capped: false });
        expect(await found({ name: 'a', tags: ['Hero'] })).toEqual({ ids: [], capped: false });
    });

    test('counts a tag merged into a wanted tag', async () => {
        await seedCharacter('a.png', 'Sam');
        await seedTag('old', 'Old');
        await seedTag('new', 'New');
        await tag('a.png', 'old');
        await user.store.lib.tags.delete('old', 'new');

        expect(await found({ tags: ['New'] })).toEqual({ ids: ['a.png'], capped: false });
    });

    test('matches a non-string name as upstream stringifies it', async () => {
        await user.store.lib.writeCard({ avatar: 'n.png' }, JSON.stringify({ spec: 'chara_card_v2', data: { name: 42 } }));
        await user.store.lib.writeCard({ avatar: 'f.png' }, JSON.stringify({ name: false }));
        await seedCharacter('a.png', '5');
        await seedCharacter('b.png', 'B');

        expect(await found({ name: '42', allowAvatar: false })).toEqual({ ids: ['n.png'], capped: false });
        expect(await found({ name: '42', allowAvatar: false, insensitive: false })).toEqual({ ids: ['n.png'], capped: false });
        const page = await user.store.lib.query({ sortField: 'name', sortOrder: 'asc', limit: 10, includeRows: false, includeHashes: true });
        expect(await user.store.lib.avatars(page.hashRows.map(r => BigInt(r.id)))).toEqual(['f.png', 'n.png', 'a.png', 'b.png']);
        expect(await user.store.lib.cards(await user.store.lib.ids(TYPE.character, ['n.png', 'f.png']))).toEqual([{ spec: 'chara_card_v2', data: { name: 42 } }, { name: false }]);
    });

    test('returns the first character without a name or tags', async () => {
        await seedCharacter('b.png', 'B');
        await seedCharacter('a.png', 'A');
        expect(await found({})).toEqual({ ids: ['a.png', 'b.png'], capped: false });
    });

    test('looks through the lists named', async () => {
        await seedCharacter('a.png', 'Sam');
        await user.store.lib.writeCard({ avatar: 'p.png', lists: ['personas'] }, JSON.stringify({ name: 'Sam' }));
        expect(await found({ name: 'Sam' })).toEqual({ ids: ['a.png', 'p.png'], capped: false });
        expect(await found({ name: 'Sam', lists: ['personas'] })).toEqual({ ids: ['p.png'], capped: false });
    });

    test('rejects bad requests', async () => {
        expect((await find({ name: 5 })).status).toBe(400);
        expect((await find({ tags: 'Hero' })).status).toBe(400);
        expect((await find({ tags: [1] })).status).toBe(400);
        expect((await find({ lists: ['groups'], name: 'x' })).status).toBe(400);
    });
});
