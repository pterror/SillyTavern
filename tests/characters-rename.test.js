/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

/** @type {import('express').Router} */
let router;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
let TYPE;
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
    ({ TYPE } = await import('../src/library-codes.js'));
    cardParser = await import('../src/character-card-parser.js');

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
    user = await fixture.emptyUser('st-characters-rename-test-');
    ({ directories } = user);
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
 */
async function seedCharacterWithFile(avatar, overrides = {}) {
    const baseImage = await fs.promises.readFile(path.join(process.cwd(), '..', 'public', 'img', 'ai4.png'));
    const name = avatar.replace(/\.png$/, '');
    const card = {
        name,
        fav: false,
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name,
            description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
            tags: [], creator: '', character_version: '', creator_notes: '',
            extensions: { fav: false, world: '' },
        },
        ...overrides,
    };
    const buffer = cardParser.write(baseImage, JSON.stringify(card));
    await fixture.writeCardWithImage(user, avatar, JSON.stringify(card), buffer);
}

describe('POST /api/characters/rename', () => {

    test('never changes date_added', async () => {
        const avatar = '11ee9c30-3aaa-7000-8000-000000000004.png';
        await seedCharacterWithFile(avatar);
        const before = await user.store.lib.character(BigInt(await fixture.characterIn(user.store, avatar)));

        await new Promise(resolve => setTimeout(resolve, 5));
        await postJson('/api/characters/rename', { character: await fixture.characterIn(user.store, avatar), new_name: 'Renamed Again' });

        const after = await user.store.lib.character(BigInt(await fixture.characterIn(user.store, avatar)));
        expect(after.added).toBe(before.added);
    });

    test('returns 400 when the character or new_name is missing', async () => {
        const r1 = await postJson('/api/characters/rename', { new_name: 'X' });
        expect(r1.status).toBe(400);
        const r2 = await postJson('/api/characters/rename', { character: '1' });
        expect(r2.status).toBe(400);
    });

    describe('past chat names', () => {
        const avatar = '11ee9c30-3aaa-7000-8000-000000000010.png';
        const wait = () => new Promise(resolve => setTimeout(resolve, 5));
        const rename = async (name, pastChats) => postJson('/api/characters/rename', { character: await fixture.characterIn(user.store, avatar), new_name: name, rename_past_chats: pastChats });
        const storedCard = async () => (await user.store.lib.cards(await user.store.lib.ids(TYPE.character, [avatar])))[0];
        const say = async (text, after, time) => {
            const chats = user.store.chats;
            if (time !== undefined) chats.now = () => time;
            try {
                const { name } = await storedCard();
                const [id] = await fixture.seedMessages(user.store, { avatar }, after, [{ name, is_user: false, is_system: false, mes: text, extra: {} }]);
                return id;
            } finally {
                chats.now = () => Date.now();
            }
        };
        const messagesAt = async at => {
            const tree = await fixture.treeOf(user.store, { avatar });
            return (await user.store.chats.load({ tree, at })).messages.map(m => m.name);
        };

        beforeEach(async () => {
            await seedCharacterWithFile(avatar, { name: 'First', data: { name: 'First', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        });

        test('keeps the old name on older messages after No', async () => {
            const a = await say('a', null, Date.now() - 10000);
            expect((await rename('Second', false)).status).toBe(204);
            await wait();
            const b = await say('b', a);
            expect(await messagesAt(b)).toEqual(['First', 'Second']);
            const card = await storedCard();
            expect(card.name).toBe('Second');
            expect(JSON.stringify(card)).not.toContain('history:name');
        });

        test('shows the new name everywhere after Yes', async () => {
            const a = await say('a', null, Date.now() - 10000);
            expect((await rename('Second', true)).status).toBe(204);
            await wait();
            const b = await say('b', a);
            expect(await messagesAt(b)).toEqual(['Second', 'Second']);
        });

        test('shows the newest name everywhere after chained renames', async () => {
            const a = await say('a', null, Date.now() - 10000);
            await rename('Second', false);
            await wait();
            const b = await say('b', a);
            await wait();
            await rename('Third', false);
            await wait();
            const c = await say('c', b);
            expect(await messagesAt(c)).toEqual(['First', 'Second', 'Third']);
            await wait();
            await rename('Fourth', true);
            expect(await messagesAt(c)).toEqual(['Fourth', 'Fourth', 'Fourth']);
        });

        test('survives a card edit and a reopen', async () => {
            const a = await say('a', null, Date.now() - 10000);
            await rename('Second', false);
            await wait();
            const b = await say('b', a);
            const character = await fixture.characterIn(user.store, avatar);
            const card = await storedCard();
            card.data.description = 'edited';
            await user.store.lib.writeCard(BigInt(character), JSON.stringify(card));
            const stores = await import('../src/user-stores.js');
            await stores.closeUserStores();
            user.store = await stores.userStore(directories, 'u');
            expect(await messagesAt(b)).toEqual(['First', 'Second']);
        });

        test('stores the history one item per entry', async () => {
            const { NAME_HISTORY, renamesOf } = await import('../src/library-codes.js');
            const { storedValues } = await import('../src/entity-values.js');
            const stored = async () => storedValues(await user.store.lib.character(BigInt(await fixture.characterIn(user.store, avatar))));
            await rename('Second', false);
            await wait();
            await rename('Third', false);
            const stores = await import('../src/user-stores.js');
            await stores.closeUserStores();
            user.store = await stores.userStore(directories, 'u');
            const { values, lists } = await stored();
            expect([...values.keys()].filter(k => typeof k === 'string' && k.startsWith('history'))).toEqual([]);
            expect(lists.get(NAME_HISTORY)).toHaveLength(2);
            const entries = renamesOf(lists.get(NAME_HISTORY));
            expect(entries.map(e => e.name)).toEqual(['First', 'Second']);
            expect(entries[0].until).toBeLessThanOrEqual(entries[1].until);
        });
    });
});
