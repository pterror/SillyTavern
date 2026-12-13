import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

/** @type {import('express').Router} */
let router;
/** @type {typeof import('../src/library-codes.js').TYPE} */
let TYPE;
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
    ({ TYPE } = await import('../src/library-codes.js'));
    cardParser = await import('../src/character-card-parser.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = { directories, profile: { handle: `test-user-${path.basename(directories.root)}` } };
        next();
    });
    app.use('/api/characters', router);
    app.use('/api/images', (await import('../src/endpoints/images.js')).router);
    app.use('/api/avatars', (await import('../src/endpoints/avatars.js')).router);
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
    await user.store.lib.writeCard(directories, avatar, JSON.stringify(card));
}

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
        await seedCharacter('Alice.png');
        await seedCharacter('Bob.png');
        await seedCharacter('Carol.png');

        const response = await postJson('/api/characters/changes', { sinceSeq: 0 });
        expect(response.status).toBe(200);
        /** @type {{seq: number, changes: {id: string, op: string}[], truncated: boolean}} */
        const body = await response.json();
        expect(body.truncated).toBe(false);
        expect(body.seq).toBe(await user.store.lib.changesEnd());
        expect(body.changes.map(c => c.id).sort()).toEqual(['Alice.png', 'Bob.png', 'Carol.png']);
        expect(body.changes.every(c => c.op === 'upsert')).toBe(true);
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

        await seedCharacter('Carol.png');

        const response = await postJson('/api/characters/changes', { sinceSeq: afterFirstTwo.seq });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: 'Carol.png', op: 'upsert', fields: null }]);
    });

    test('returns a deleted character as a delete entry', async () => {
        await seedCharacter('Alice.png');
        const afterCreate = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();

        await user.store.lib.deleteEntity(TYPE.character, 'Alice.png');

        const response = await postJson('/api/characters/changes', { sinceSeq: afterCreate.seq });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: 'Alice.png', op: 'delete' }]);
    });

    test('collapses an edit then delete into one delete', async () => {
        await seedCharacter('Alice.png');
        const afterCreate = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();

        await seedCharacter('Alice.png', { data: { name: 'Alice', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        await user.store.lib.deleteEntity(TYPE.character, 'Alice.png');

        const response = await postJson('/api/characters/changes', { sinceSeq: afterCreate.seq });
        const body = await response.json();
        expect(body.changes).toEqual([{ id: 'Alice.png', op: 'delete' }]);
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
        expect(body.changes).toEqual([{ id: 'Legacy.png', op: 'upsert', fields: null }]);
    });

    test('reports chat changes as changes of the owner', async () => {
        await seedCharacter('Alice.png');
        await user.store.lib.writeGroup({ id: '100', name: 'Party', members: ['Alice.png'] });
        const { newSessionKey } = await import('../src/chat-engine.js');
        const actor = { user: 'u', session: newSessionKey() };
        const owners = [{ avatar: 'Alice.png' }, { group: '100' }];
        const trees = await Promise.all(owners.map(owner => fixture.treeOf(user.store, owner)));
        const ownerChanges = [{ id: 'Alice.png', op: 'upsert', fields: null }, { id: '100', op: 'upsert', type: 'group' }];
        let seq = (await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json()).seq;
        const since = async () => {
            const body = await (await postJson('/api/characters/changes', { sinceSeq: seq })).json();
            seq = body.seq;
            return body.changes;
        };

        await fixture.seedMessages(user.store, owners[0], null, [{ name: 'Alice', is_user: false, mes: 'hi', send_date: 1, extra: {} }], { session: actor.session });
        await fixture.seedMessages(user.store, owners[1], null, [{ name: 'Alice', is_user: false, mes: 'hi', send_date: 1, extra: {} }], { session: actor.session });
        expect(await since()).toEqual([]);

        const made = [];
        for (const tree of trees) made.push(await user.store.chats.createBookmark({ tree, node_id: null, name: 'Saved', actor }));
        expect(made.every(m => m.ok)).toBe(true);
        expect(await since()).toEqual(ownerChanges);

        for (const [i, tree] of trees.entries()) {
            expect((await user.store.chats.changeBookmark({ tree, bookmark: String(made[i].bookmark), change: { name: 'Renamed' } })).ok).toBe(true);
        }
        expect(await since()).toEqual(ownerChanges);

        for (const [i, tree] of trees.entries()) {
            expect((await user.store.chats.changeBookmark({ tree, bookmark: String(made[i].bookmark), change: { delete: true } })).ok).toBe(true);
        }
        expect(await since()).toEqual(ownerChanges);
    });

    test('marks group changes as groups', async () => {
        await seedCharacter('Alice.png');
        await user.store.lib.writeGroup({ id: '100', name: 'Party', members: ['Alice.png'] });
        await user.store.lib.writeGroup({ id: '200', name: 'Other', members: [] });
        const afterCreate = await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json();
        expect(afterCreate.changes).toEqual([
            { id: 'Alice.png', op: 'upsert', fields: null },
            { id: '100', op: 'upsert', type: 'group' },
            { id: '200', op: 'upsert', type: 'group' },
        ]);

        await user.store.lib.updateGroup('100', group => { group.name = 'Renamed'; });
        await user.store.lib.deleteEntity(TYPE.group, '200');

        const body = await (await postJson('/api/characters/changes', { sinceSeq: afterCreate.seq })).json();
        expect(body.changes).toEqual([{ id: '100', op: 'upsert', type: 'group' }, { id: '200', op: 'delete', type: 'group' }]);
    });
});

describe('records that display a changed record', () => {
    /** @type {Buffer} */
    let png;

    beforeAll(async () => {
        const { Jimp } = await import('../src/jimp.js');
        png = Buffer.from(await new Jimp({ width: 40, height: 60, color: 0x336699ff }).getBuffer('image/png'));
    });

    const end = async () => (await (await postJson('/api/characters/changes', { sinceSeq: 0 })).json()).seq;
    const since = async (/** @type {number} */ seq) => (await (await postJson('/api/characters/changes', { sinceSeq: seq })).json()).changes;

    test('reports a group when the crop of its own image changes', async () => {
        const saved = await (await postJson('/api/images/upload', { image: png.toString('base64'), format: 'png', ch_name: '100', filename: 'avatar' })).json();
        await user.store.lib.writeGroup({ id: '100', name: 'Party', members: [], avatar_url: saved.path });
        await user.store.lib.writeGroup({ id: '200', name: 'Other', members: [] });
        const seq = await end();
        expect((await postJson('/api/images/crop', { path: saved.path, crop: { x: 0, y: 0, width: 20, height: 30 } })).status).toBe(200);
        expect(await since(seq)).toEqual([{ id: '100', op: 'upsert', type: 'group' }]);
    });

    test('reports the groups whose collage shows a character whose crop changes', async () => {
        fs.writeFileSync(path.join(directories.characters, 'Alice.png'), cardParser.write(png, JSON.stringify({ name: 'Alice', data: { name: 'Alice', extensions: {} } })));
        await seedCharacter('Alice.png');
        for (const avatar of ['B.png', 'C.png', 'D.png', 'E.png']) await seedCharacter(avatar);
        await user.store.lib.writeGroup({ id: '100', name: 'Shown', members: ['Alice.png', 'B.png'] });
        await user.store.lib.writeGroup({ id: '200', name: 'Past the collage', members: ['B.png', 'C.png', 'D.png', 'E.png', 'Alice.png'] });
        await user.store.lib.writeGroup({ id: '300', name: 'Without', members: ['B.png'] });
        const seq = await end();
        expect((await postJson('/api/characters/crop', { avatar_url: 'Alice.png', crop: { x: 0, y: 0, width: 20, height: 30 } })).status).toBe(200);
        expect((await since(seq)).map(c => [c.id, c.op, c.type])).toEqual([['Alice.png', 'upsert', undefined], ['100', 'upsert', 'group']]);
    });

    test('reports the groups whose collage shows a character whose avatar is removed', async () => {
        const { stillHash, animatedHash } = await import('../src/image-identity.js');
        fs.writeFileSync(path.join(directories.characters, 'Alice.png'), png);
        await user.store.lib.writeCard(directories, 'Alice.png', JSON.stringify({ name: 'Alice', data: { name: 'Alice', extensions: {} } }), { avatarIdentityHash: stillHash(png), animatedHash: animatedHash(png) });
        await seedCharacter('B.png');
        await user.store.lib.writeGroup({ id: '100', name: 'Shown', members: ['Alice.png', 'B.png'] });
        await user.store.lib.writeGroup({ id: '300', name: 'Without', members: ['B.png'] });
        const seq = await end();
        expect((await postJson('/api/characters/remove-avatar', { avatar_url: 'Alice.png' })).status).toBe(200);
        expect((await since(seq)).map(c => [c.id, c.op, c.type])).toEqual([['Alice.png', 'upsert', undefined], ['100', 'upsert', 'group']]);
    });

    test('reports a persona when its record or its image changes', async () => {
        const { writePersonaImage } = await import('../src/image-entities.js');
        fs.writeFileSync(path.join(directories.avatars, 'face.png'), png);
        await writePersonaImage(user.store.lib, 'face.png', png);
        const id = user.store.lib.nextId++;
        await user.store.lib.store.commit([{ kind: 'entityCreate', entity: id, type: TYPE.persona, key: 'face.png', added: Date.now() }, { kind: 'textValue', entity: id, field: 'name', text: 'Face' }]);
        let seq = await end();

        await user.store.lib.store.commit([{ kind: 'textValue', entity: id, field: 'description', text: 'Edited elsewhere' }]);
        expect(await since(seq)).toEqual([{ id: 'face.png', op: 'upsert', type: 'persona' }]);

        seq = await end();
        expect((await postJson('/api/avatars/crop', { avatar: 'face.png', crop: { x: 0, y: 0, width: 20, height: 30 } })).status).toBe(200);
        expect(await since(seq)).toEqual([{ id: 'face.png', op: 'upsert', type: 'persona' }]);

        seq = await end();
        await user.store.lib.deleteEntity(TYPE.persona, 'face.png');
        expect(await since(seq)).toEqual([{ id: 'face.png', op: 'delete', type: 'persona' }]);
    });

    test('gives personas\' records with the hashes of the settings that hold them', async () => {
        fs.writeFileSync(path.join(directories.root, 'settings.json'), JSON.stringify({ power_user: { persona_data: { 'face.png': { name: 'Face', description: 'Kept' } } } }));
        const body = await (await postJson('/api/avatars/personas', { avatars: ['face.png', 'gone.png'] })).json();
        expect(body.records['face.png']).toMatchObject({ name: 'Face', description: 'Kept' });
        expect(body.records['gone.png']).toBeNull();
        expect(typeof body.settingsHashes['power_user.persona_data']).toBe('number');
    });
});
