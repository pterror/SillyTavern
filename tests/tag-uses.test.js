import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { testTmpdir } from './util/temp-run-root.js';

const originalCwd = process.cwd();
afterAll(() => process.chdir(originalCwd));

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let baseUrl;
/** @type {string} */
let TAG_USES_FIELD;

beforeAll(async () => {
    const { router: characters } = await import('../src/endpoints/characters.js');
    const { router: tags } = await import('../src/endpoints/tags.js');
    ({ TAG_USES_FIELD } = await import('../src/library-codes.js'));
    process.chdir(path.resolve(originalCwd, '..'));
    const express = (await import('express')).default;
    const multer = (await import('multer')).default;
    const app = express();
    app.use(multer({ dest: fs.mkdtempSync(path.join(testTmpdir(), 'st-tag-uses-uploads-')) }).single('avatar'));
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', characters);
    app.use('/api/tags', tags);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-tag-uses-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

const lib = () => user.store.lib;

/** @param {string} path @param {object} body */
async function post(path, body) {
    return fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** @param {string} avatar @param {string[]} [tags] @param {object} [data] */
async function writeCharacter(avatar, tags = [], data = {}) {
    const name = avatar.replace(/\.png$/, '');
    await lib().writeCard(user.directories, avatar, JSON.stringify({ name, spec: 'chara_card_v2', spec_version: '2.0', data: { name, tags, extensions: {}, ...data } }));
}

/** @param {string[]} ids */
async function makeTags(ids) {
    for (const id of ids) await lib().tags.create({ id, name: `Tag ${id}` });
}

/** @param {string} avatar @param {string[]} ids */
async function assign(avatar, ids) {
    for (const id of ids) expect((await lib().tags.assign(avatar, id)).result).toBe('ok');
}

/** @param {string} avatar */
async function exportedTags(avatar) {
    const response = await post('/api/characters/export', { format: 'json', avatar_url: avatar });
    expect(response.status).toBe(200);
    const card = await response.json();
    return card.data.tags;
}

describe('tag uses', () => {
    test('a use follows its tag default, public unless the tag is personal', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['a', 'b']);
        expect(await lib().tags.publicTagNames('c.png')).toEqual(['Tag a', 'Tag b']);
        await lib().tags.edit('b', { personal: true });
        expect(await lib().tags.publicTagNames('c.png')).toEqual(['Tag a']);
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': {} });
    });

    test('an override is kept only where it differs from the default', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        expect(await lib().tags.setUse('c.png', 'a', false)).toBe('ok');
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': { a: false } });
        expect(await lib().tags.publicTagNames('c.png')).toEqual([]);
        expect(await lib().tags.setUse('c.png', 'a', true)).toBe('ok');
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': {} });
        expect(await lib().tags.publicTagNames('c.png')).toEqual(['Tag a']);
    });

    test('changing a tag default flips the uses that follow it, not the switched ones', async () => {
        await makeTags(['a']);
        for (const c of ['c1.png', 'c2.png', 'c3.png']) {
            await writeCharacter(c);
            await assign(c, ['a']);
        }
        await lib().tags.setUse('c3.png', 'a', false);
        await lib().tags.edit('a', { personal: true });
        expect(await lib().tags.publicTagNames('c1.png')).toEqual([]);
        expect(await lib().tags.publicTagNames('c2.png')).toEqual([]);
        expect(await lib().tags.publicTagNames('c3.png')).toEqual([]);
        await lib().tags.setUse('c2.png', 'a', true);
        await lib().tags.edit('a', { personal: false });
        expect(await lib().tags.publicTagNames('c1.png')).toEqual(['Tag a']);
        expect(await lib().tags.publicTagNames('c2.png')).toEqual(['Tag a']);
        expect(await lib().tags.publicTagNames('c3.png')).toEqual([]);
    });

    test('refuses a tag the character does not carry, and groups', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        expect(await lib().tags.setUse('c.png', 'a', false)).toBe('not_assigned');
        expect(await lib().tags.setUse('missing.png', 'a', false)).toBe('not_found');
        await lib().writeGroup({ id: 'g1', name: 'g1', members: [], fav: false });
        await assign('g1', ['a']);
        expect(await lib().tags.setUse('g1', 'a', false)).toBe('not_found');
        expect((await post('/api/tags/use', { id: 'c.png', tagId: 'a', public: false })).status).toBe(404);
        expect((await post('/api/tags/use', { id: 'c.png', tagId: 'a' })).status).toBe(400);
    });

    test('unassigning drops the override, so a later assign follows the default', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse('c.png', 'a', false);
        await lib().tags.unassign('c.png', 'a');
        await assign('c.png', ['a']);
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': {} });
        expect(await lib().tags.publicTagNames('c.png')).toEqual(['Tag a']);
    });

    test('card writes keep the overrides and cards never carry them', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse('c.png', 'a', false);
        await writeCharacter('c.png', [], { description: 'changed' });
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': { a: false } });
        const [card] = /** @type {any[]} */ (await lib().cards(['c.png']));
        expect(card.data.description).toBe('changed');
        expect(JSON.stringify(card)).not.toContain(TAG_USES_FIELD);
    });

    test('the routes read and set overrides', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['a', 'b']);
        expect((await post('/api/tags/use', { id: 'c.png', tagId: 'b', public: false })).status).toBe(200);
        expect(await (await post('/api/tags/uses', { ids: ['c.png', 'nobody.png'] })).json()).toEqual({ 'c.png': { b: false }, 'nobody.png': {} });
    });
});

describe('import and export', () => {
    /** @param {object} card */
    async function importJson(card) {
        const formData = new FormData();
        formData.append('avatar', new Blob([JSON.stringify(card)], { type: 'application/json' }), 'card.json');
        formData.append('file_type', 'json');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', body: formData });
        expect(response.status).toBe(200);
        return response.json();
    }

    test('import brings every card tag in as a public use, creating missing tags', async () => {
        await lib().tags.create({ id: 'own', name: 'Own' });
        await lib().tags.create({ id: 'mine', name: 'Mine', personal: true });
        const imported = await importJson({ name: 'Imp', tags: ['own', 'Fresh', 'mine', 'ROOT'] });
        const avatar = imported.character.avatar;
        expect(imported.tagDefinitions.map((/** @type {any} */ t) => t.name)).toEqual(['Own', 'Fresh', 'Mine']);
        expect(await lib().tags.useOverrides([avatar])).toEqual({ [avatar]: { mine: true } });
        expect(await lib().tags.publicTagNames(avatar)).toEqual(['Own', 'Fresh', 'Mine']);
    });

    test('export writes exactly the public uses as the card tags', async () => {
        await makeTags(['a', 'b', 'c']);
        await writeCharacter('c.png', ['From card']);
        await assign('c.png', ['a', 'b', 'c']);
        await lib().tags.edit('b', { personal: true });
        await lib().tags.setUse('c.png', 'c', false);
        expect(await exportedTags('c.png')).toEqual(['Tag a']);
        await lib().tags.setUse('c.png', 'b', true);
        expect(await exportedTags('c.png')).toEqual(['Tag a', 'Tag b']);
    });

    test('seeding leaves a use the character already had as it was', async () => {
        await lib().tags.create({ id: 'mine', name: 'Mine', personal: true });
        await writeCharacter('c.png', ['Mine']);
        await assign('c.png', ['mine']);
        expect((await lib().tags.seedCardTags('c.png')).added).toBe(0);
        expect(await lib().tags.publicTagNames('c.png')).toEqual([]);
    });

    test('a duplicate keeps the original switched uses', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse('c.png', 'a', false);
        const response = await post('/api/characters/duplicate', { avatar_url: 'c.png' });
        expect(response.status).toBe(200);
        const { path: copy } = await response.json();
        expect(await lib().tags.useOverrides([copy])).toEqual({ [copy]: { a: false } });
    });
});

describe('adoptCardTags', () => {
    test('makes the card tags a character does not carry public uses, once', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c1.png', ['Tag a', 'Tag b', 'New']);
        await writeCharacter('c2.png', ['Tag a']);
        await writeCharacter('c3.png');
        await assign('c1.png', ['a']);
        await assign('c2.png', ['a']);
        expect(await lib().tags.adoptCardTags({ dry: true })).toEqual({ done: false, characters: 1, uses: 2, ordered: 0 });
        expect((await lib().tags.tagIdsFor(['c1.png']))['c1.png']).toEqual(['a']);
        expect(await lib().tags.adoptCardTags()).toEqual({ done: false, characters: 1, uses: 2, ordered: 0 });
        expect((await lib().tags.publicTagNames('c1.png')).sort()).toEqual(['New', 'Tag a', 'Tag b']);
        expect(await lib().tags.publicTagNames('c2.png')).toEqual(['Tag a']);
        await lib().tags.unassign('c1.png', 'b');
        expect(await lib().tags.adoptCardTags()).toEqual({ done: true, characters: 0, uses: 0, ordered: 0 });
        expect((await lib().tags.publicTagNames('c1.png')).sort()).toEqual(['New', 'Tag a']);
    });
});

describe('assignment order', () => {
    test('export lists the public uses in the order they were assigned; a reassigned tag goes last', async () => {
        await makeTags(['a', 'b', 'c']);
        await writeCharacter('c.png');
        await assign('c.png', ['b', 'a', 'c']);
        expect(await exportedTags('c.png')).toEqual(['Tag b', 'Tag a', 'Tag c']);
        await lib().tags.unassign('c.png', 'a');
        await assign('c.png', ['a']);
        expect(await exportedTags('c.png')).toEqual(['Tag b', 'Tag c', 'Tag a']);
    });

    test('a duplicate keeps the order', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['b', 'a']);
        const { path: copy } = await (await post('/api/characters/duplicate', { avatar_url: 'c.png' })).json();
        expect(await exportedTags(copy)).toEqual(['Tag b', 'Tag a']);
    });

    test('adoptCardTags gives a character with no stored order its card order', async () => {
        const { TYPE } = await import('../src/library-codes.js');
        await makeTags(['a', 'b']);
        await writeCharacter('c.png', ['Tag b', 'Tag a']);
        for (const id of ['a', 'b']) await lib().assignTag(TYPE.character, 'c.png', id, true);
        expect(await lib().tags.adoptCardTags({ dry: true })).toEqual({ done: false, characters: 0, uses: 0, ordered: 1 });
        expect(await lib().tags.adoptCardTags()).toEqual({ done: false, characters: 0, uses: 0, ordered: 1 });
        expect(await exportedTags('c.png')).toEqual(['Tag b', 'Tag a']);
    });
});

describe('merges', () => {
    test('a merged-away tag\'s switch moves to the target where the character has none, and its place with it', async () => {
        await makeTags(['a', 'b', 'x']);
        await lib().tags.edit('a', { personal: true });
        await writeCharacter('one.png');
        await writeCharacter('two.png');
        await writeCharacter('three.png');
        await assign('one.png', ['a', 'x']);
        await lib().tags.setUse('one.png', 'a', true);
        await assign('two.png', ['a', 'b']);
        await lib().tags.setUse('two.png', 'a', true);
        await lib().tags.setUse('two.png', 'b', false);
        await assign('three.png', ['a']);
        expect((await lib().tags.delete('a', 'b')).mergedInto).toBe('b');
        await lib().tags.edit('b', { personal: true });
        expect(await lib().tags.useOverrides(['one.png', 'two.png', 'three.png'])).toEqual({ 'one.png': { b: true }, 'two.png': { b: false }, 'three.png': {} });
        expect(await exportedTags('one.png')).toEqual(['Tag b', 'Tag x']);
        expect(await exportedTags('two.png')).toEqual([]);
        await lib().tags.setUse('one.png', 'x', false);
        expect(await lib().tags.useOverrides(['one.png'])).toEqual({ 'one.png': { b: true, x: false } });
    });

    test('a carried switch equal to the target default is dropped', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse('c.png', 'a', false);
        await lib().tags.edit('b', { personal: true });
        await lib().tags.delete('a', 'b');
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': {} });
        expect(await exportedTags('c.png')).toEqual([]);
    });
});

describe('backup and restore', () => {
    test('a backup holds the switches and the order; restoring brings them back', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['b', 'a']);
        await lib().tags.setUse('c.png', 'a', false);
        const backup = await (await post('/api/tags/backup', {})).json();
        expect(backup.tag_map['c.png']).toEqual(['b', 'a']);
        expect(backup.tag_uses).toEqual({ 'c.png': { a: false } });
        await lib().tags.unassign('c.png', 'a');
        await lib().tags.unassign('c.png', 'b');
        const restored = await post('/api/tags/restore', { tags: backup.tags, tagMap: backup.tag_map, tagUses: backup.tag_uses, overwrite: false });
        expect(restored.status).toBe(200);
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': { a: false } });
        expect(await exportedTags('c.png')).toEqual(['Tag b']);
        expect((await post('/api/tags/restore', { tags: [], tagMap: {}, tagUses: [], overwrite: false })).status).toBe(400);
    });

    test('without overwrite a switch the character has stays', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.edit('a', { personal: true });
        await lib().tags.setUse('c.png', 'a', true);
        await post('/api/tags/restore', { tags: [], tagMap: {}, tagUses: { 'c.png': { a: false } }, overwrite: false });
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': { a: true } });
        await post('/api/tags/restore', { tags: [], tagMap: {}, tagUses: { 'c.png': { a: false } }, overwrite: true });
        expect(await lib().tags.useOverrides(['c.png'])).toEqual({ 'c.png': {} });
    });
});

describe('create', () => {
    test('a new character takes its draft\'s switched uses (tag_uses)', async () => {
        await makeTags(['a', 'b']);
        const form = new FormData();
        form.append('ch_name', 'Drafted');
        form.append('tag_ids', 'a');
        form.append('tag_ids', 'b');
        form.append('tag_uses', JSON.stringify({ a: false }));
        const response = await fetch(`${baseUrl}/api/characters/create`, { method: 'POST', body: form });
        expect(response.status).toBe(200);
        const avatar = (await response.text()).trim();
        expect(await lib().tags.useOverrides([avatar])).toEqual({ [avatar]: { a: false } });
        expect(await exportedTags(avatar)).toEqual(['Tag b']);
    });
});
