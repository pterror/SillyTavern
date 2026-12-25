/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { TYPE } from '../src/library-codes.js';

/** @type {import('express').Router} */
let router;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    ({ router } = await import('../src/endpoints/characters.js'));
    fixture = await import('./converted-user.fixture.js');
    cardParser = await import('../src/character-card-parser.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = { directories, profile: { handle: `test-user-${path.basename(directories.root)}` } };
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-characters-changes-test-');
    directories = user.directories;
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

async function postJson(urlPath, body) {
    const response = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return response;
}

/**
 * @param {string} avatar
 * @param {object} overrides
 * @returns {Promise<string>} its id
 */
async function seedCharacter(avatar, overrides = {}) {
    const card = {
        name: avatar.replace(/\.png$/, ''),
        fav: false,
        data: {
            name: avatar.replace(/\.png$/, ''),
            tags: [],
            creator: '',
            character_version: '',
            creator_notes: '',
            extensions: { fav: false, world: '' },
        },
        ...overrides,
    };
    const [known] = await user.store.lib.ids(TYPE.character, [avatar]);
    return String((await user.store.lib.writeCard(known ?? { avatar }, JSON.stringify(card))).id);
}

const toBin = (/** @type {string} */ id) => user.store.lib.store.commit([{ kind: 'binned', entity: BigInt(id), time: Date.now() }]);

describe('POST /api/characters/changes', () => {
    test('rejects a missing/invalid sinceSeq with 400', async () => {
        expect((await postJson('/api/characters/changes', {})).status).toBe(400);
        expect((await postJson('/api/characters/changes', { sinceSeq: -1 })).status).toBe(400);
        expect((await postJson('/api/characters/changes', { sinceSeq: 'nope' })).status).toBe(400);
    });

    test('returns no changes at seq 0 for an empty library', async () => {
        const response = await postJson('/api/characters/changes', { sinceSeq: 0 });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ seq: 0, changes: [], truncated: false, hasMore: false });
    });

    test('lists every character as an upsert from sinceSeq 0', async () => {
        const ids = [await seedCharacter('Alice.png'), await seedCharacter('Bob.png'), await seedCharacter('Carol.png')];

        const response = await postJson('/api/characters/changes', { sinceSeq: 0 });
        expect(response.status).toBe(200);
        /** @type {{seq: number, changes: {id: string, op: string}[], truncated: boolean}} */
        const body = await response.json();
        expect(body.truncated).toBe(false);
        expect(body.seq).toBe(await user.store.lib.changesEnd());
        expect(body.changes).toEqual(ids.map(id => ({ id, type: 'character', op: 'upsert' })));
    });

    test('returns no changes for a client at the current seq', async () => {
        await seedCharacter('Alice.png');
        const first = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();

        const second = await postJson('/api/characters/changes', { sinceSeq: first.seq });
        expect(second.status).toBe(200);
        expect(await second.json()).toEqual({ seq: first.seq, changes: [], truncated: false, hasMore: false });
    });

    test('returns only ids changed since sinceSeq', async () => {
        await seedCharacter('Alice.png');
        await seedCharacter('Bob.png');
        const afterFirstTwo = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();

        const carol = await seedCharacter('Carol.png');

        const response = await postJson('/api/characters/changes', { sinceSeq: afterFirstTwo.seq });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: carol, type: 'character', op: 'upsert' }]);
    });

    test('returns a deleted character as a delete entry', async () => {
        const alice = await seedCharacter('Alice.png');
        const afterCreate = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();

        await toBin(alice);

        const response = await postJson('/api/characters/changes', { sinceSeq: afterCreate.seq });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: alice, type: 'character', op: 'delete' }]);
    });

    test('collapses an edit then delete into one delete', async () => {
        const alice = await seedCharacter('Alice.png');
        const afterCreate = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();

        await seedCharacter('Alice.png', { data: { name: 'Alice', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await toBin(alice);

        const response = await postJson('/api/characters/changes', { sinceSeq: afterCreate.seq });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: alice, type: 'character', op: 'delete' }]);
    });

    test('logs a change for a card imported by rescan', async () => {
        const baseImage = await fs.promises.readFile(path.join(process.cwd(), '..', 'public', 'img', 'ai4.png'));
        const card = {
            name: 'Legacy', fav: false, spec: 'chara_card_v2', spec_version: '2.0',
            data: {
                name: 'Legacy', description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
                tags: [], creator: '', character_version: '', creator_notes: '',
                extensions: { fav: false, world: '' },
            },
        };
        const buffer = cardParser.write(baseImage, JSON.stringify(card));
        await fs.promises.writeFile(path.join(directories.characters, 'Legacy.png'), buffer);

        const { watchDroppedCharacters } = await import('../src/endpoints/characters.js');
        const watch = watchDroppedCharacters(directories);
        try {
            await watch.first;
        } finally {
            await watch.close();
        }

        const response = await postJson('/api/characters/changes', { sinceSeq: 0 });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: await fixture.characterIn(user.store, 'Legacy.png'), type: 'character', op: 'upsert' }]);
    });

    test('a history changes with its bookmarks, not with its messages', async () => {
        await seedCharacter('Alice.png');
        const { newSessionKey } = await import('../src/chat-engine.js');
        const actor = { user: 'u', session: newSessionKey() };
        const people = { avatar: 'Alice.png' };
        const tree = await fixture.treeOf(user.store, people);
        const changed = [{ id: String(tree), type: 'history', op: 'upsert' }];
        let seq = (await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json()).seq;
        const since = async () => {
            const body = await (await postJson('/api/characters/changes', { sinceSeq: seq })).json();
            seq = body.seq;
            return body.changes;
        };

        await fixture.seedMessages(user.store, people, null, [{ name: 'Alice', is_user: false, mes: 'hi', send_date: 1, extra: {} }], { session: actor.session });
        expect(await since()).toEqual([]);

        const made = await user.store.chats.createBookmark({ tree, node_id: null, name: 'Saved', actor });
        expect(made.ok).toBe(true);
        expect(await since()).toEqual(changed);
        for (const change of [{ name: 'Renamed' }, { delete: true }]) {
            expect((await user.store.chats.changeBookmark({ tree, bookmark: String(made.bookmark), change })).ok).toBe(true);
            expect(await since()).toEqual(changed);
        }
    });

    test('lists histories, those that went to the bin as deleted', async () => {
        const [party, other] = [await fixture.writeHistory(user.store.lib, { name: 'Party' }), await fixture.writeHistory(user.store.lib, { name: 'Other' })];
        const afterCreate = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();
        expect(afterCreate.changes).toEqual([party, other].map(id => ({ id, type: 'history', op: 'upsert' })));

        await user.store.lib.setFav(BigInt(party), true);
        await toBin(other);
        const body = await (await postJson('/api/characters/changes', { sinceSeq: afterCreate.seq })).json();
        expect(body.changes).toEqual([{ id: party, type: 'history', op: 'upsert' }, { id: other, type: 'history', op: 'delete' }]);
    });
});
