import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { writeHistory } from './converted-user.fixture.js';
import { NamedThings } from './tag-store-reads.js';
import { newSessionKey } from '../src/chat-engine.js';
import { SESSION_HEADER } from '../src/request-session.js';
import { testTmpdir } from './util/temp-run-root.js';

const originalCwd = process.cwd();
afterAll(() => process.chdir(originalCwd));

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {NamedThings} */
let things;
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
    things = new NamedThings();
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-tag-uses-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

const lib = () => user.store.lib;
const idOf = (/** @type {string} */ name) => String(things.id(name));
const publicNames = (/** @type {string} */ name) => lib().tags.publicTagNames(things.id(name));
const overrides = async (/** @type {string[]} */ ...names) => things.named(await lib().tags.useOverrides(names.map(name => things.id(name))));

/** @param {string} path @param {object} body */
async function post(path, body) {
    return fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** @param {string} avatar @param {string[]} [tags] @param {object} [data] */
async function writeCharacter(avatar, tags = [], data = {}) {
    const name = avatar.replace(/\.png$/, '');
    const { id } = await lib().writeCard(things.has(avatar) ? things.id(avatar) : { avatar }, JSON.stringify({ name, spec: 'chara_card_v2', spec_version: '2.0', data: { name, tags, extensions: {}, ...data } }));
    things.set(avatar, id);
}

/** @param {string[]} ids */
async function makeTags(ids) {
    for (const id of ids) await lib().tags.create({ id, name: `Tag ${id}` });
}

/** @param {string} avatar @param {string[]} ids */
async function assign(avatar, ids) {
    for (const id of ids) expect((await lib().tags.assign(things.id(avatar), id)).result).toBe('ok');
}

/** @param {string} avatar */
async function exportedTags(avatar) {
    const response = await post('/api/characters/export', { format: 'json', character: idOf(avatar) });
    expect(response.status).toBe(200);
    const card = await response.json();
    return card.data.tags;
}

describe('tag uses', () => {
    test('a use follows its tag default, public unless the tag is personal', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['a', 'b']);
        expect(await publicNames('c.png')).toEqual(['Tag a', 'Tag b']);
        await lib().tags.edit('b', { personal: true });
        expect(await publicNames('c.png')).toEqual(['Tag a']);
        expect(await overrides('c.png')).toEqual({ 'c.png': {} });
    });

    test('an override is kept only where it differs from the default', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        expect(await lib().tags.setUse(things.id('c.png'), 'a', false)).toBe('ok');
        expect(await overrides('c.png')).toEqual({ 'c.png': { a: false } });
        expect(await publicNames('c.png')).toEqual([]);
        expect(await lib().tags.setUse(things.id('c.png'), 'a', true)).toBe('ok');
        expect(await overrides('c.png')).toEqual({ 'c.png': {} });
        expect(await publicNames('c.png')).toEqual(['Tag a']);
    });

    test('changing a tag default flips the uses that follow it, not the switched ones', async () => {
        await makeTags(['a']);
        for (const c of ['c1.png', 'c2.png', 'c3.png']) {
            await writeCharacter(c);
            await assign(c, ['a']);
        }
        await lib().tags.setUse(things.id('c3.png'), 'a', false);
        await lib().tags.edit('a', { personal: true });
        expect(await publicNames('c1.png')).toEqual([]);
        expect(await publicNames('c2.png')).toEqual([]);
        expect(await publicNames('c3.png')).toEqual([]);
        await lib().tags.setUse(things.id('c2.png'), 'a', true);
        await lib().tags.edit('a', { personal: false });
        expect(await publicNames('c1.png')).toEqual(['Tag a']);
        expect(await publicNames('c2.png')).toEqual(['Tag a']);
        expect(await publicNames('c3.png')).toEqual([]);
    });

    test('refuses a tag the character does not carry, and histories', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        expect(await lib().tags.setUse(things.id('c.png'), 'a', false)).toBe('not_assigned');
        expect(await lib().tags.setUse(99999n, 'a', false)).toBe('not_found');
        things.set('Trio', await writeHistory(lib()));
        await assign('Trio', ['a']);
        expect(await lib().tags.setUse(things.id('Trio'), 'a', false)).toBe('not_found');
        expect((await post('/api/tags/use', { id: idOf('c.png'), tagId: 'a', public: false })).status).toBe(404);
        expect((await post('/api/tags/use', { id: idOf('c.png'), tagId: 'a' })).status).toBe(400);
    });

    test('unassigning drops the override, so a later assign follows the default', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse(things.id('c.png'), 'a', false);
        await lib().tags.unassign(things.id('c.png'), 'a');
        await assign('c.png', ['a']);
        expect(await overrides('c.png')).toEqual({ 'c.png': {} });
        expect(await publicNames('c.png')).toEqual(['Tag a']);
    });

    test('card writes keep the overrides and cards never carry them', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse(things.id('c.png'), 'a', false);
        await writeCharacter('c.png', [], { description: 'changed' });
        expect(await overrides('c.png')).toEqual({ 'c.png': { a: false } });
        const [card] = /** @type {any[]} */ (await lib().cards([things.id('c.png')]));
        expect(card.data.description).toBe('changed');
        expect(JSON.stringify(card)).not.toContain(TAG_USES_FIELD);
    });

    test('the routes read and set overrides', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['a', 'b']);
        expect((await post('/api/tags/use', { id: idOf('c.png'), tagId: 'b', public: false })).status).toBe(200);
        expect(await (await post('/api/tags/uses', { ids: [idOf('c.png'), '99999'] })).json()).toEqual({ [idOf('c.png')]: { b: false }, 99999: {} });
    });
});

describe('import and export', () => {
    /** @param {object} card */
    async function importJson(card) {
        const formData = new FormData();
        formData.append('avatar', new Blob([JSON.stringify(card)], { type: 'application/json' }), 'card.json');
        formData.append('file_type', 'json');
        const response = await fetch(`${baseUrl}/api/characters/import`, { method: 'POST', headers: { [SESSION_HEADER]: newSessionKey() }, body: formData });
        expect(response.status).toBe(200);
        return response.json();
    }

    test('import brings every card tag in as a public use, creating missing tags', async () => {
        await lib().tags.create({ id: 'own', name: 'Own' });
        await lib().tags.create({ id: 'mine', name: 'Mine', personal: true });
        const imported = await importJson({ name: 'Imp', tags: ['own', 'Fresh', 'mine', 'ROOT'] });
        things.set('Imp', imported.character);
        expect(imported.tagDefinitions.map((/** @type {any} */ t) => t.name)).toEqual(['Own', 'Fresh', 'Mine']);
        expect(await overrides('Imp')).toEqual({ Imp: { mine: true } });
        expect(await publicNames('Imp')).toEqual(['Own', 'Fresh', 'Mine']);
    });

    test('export writes exactly the public uses as the card tags', async () => {
        await makeTags(['a', 'b', 'c']);
        await writeCharacter('c.png', ['From card']);
        await assign('c.png', ['a', 'b', 'c']);
        await lib().tags.edit('b', { personal: true });
        await lib().tags.setUse(things.id('c.png'), 'c', false);
        expect(await exportedTags('c.png')).toEqual(['Tag a']);
        await lib().tags.setUse(things.id('c.png'), 'b', true);
        expect(await exportedTags('c.png')).toEqual(['Tag a', 'Tag b']);
    });

    test('seeding leaves a use the character already had as it was', async () => {
        await lib().tags.create({ id: 'mine', name: 'Mine', personal: true });
        await writeCharacter('c.png', ['Mine']);
        await assign('c.png', ['mine']);
        expect((await lib().tags.seedCardTags(things.id('c.png'))).added).toBe(0);
        expect(await publicNames('c.png')).toEqual([]);
    });

    test('cards brought in at once share the new tag they both state', async () => {
        await writeCharacter('c.png', ['Shared']);
        await writeCharacter('d.png', ['Shared']);
        const [one, other] = await Promise.all(['c.png', 'd.png'].map(name => lib().tags.seedCardTags(things.id(name))));
        expect(one.tagIds).toHaveLength(1);
        expect(other.tagIds).toEqual(one.tagIds);
    });

    test('a duplicate keeps the original switched uses', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse(things.id('c.png'), 'a', false);
        const response = await post('/api/characters/duplicate', { character: idOf('c.png') });
        expect(response.status).toBe(200);
        things.set('copy', (await response.json()).character);
        expect(await overrides('copy')).toEqual({ copy: { a: false } });
    });
});

describe('assignment order', () => {
    test('export lists the public uses in the order they were assigned; a reassigned tag goes last', async () => {
        await makeTags(['a', 'b', 'c']);
        await writeCharacter('c.png');
        await assign('c.png', ['b', 'a', 'c']);
        expect(await exportedTags('c.png')).toEqual(['Tag b', 'Tag a', 'Tag c']);
        await lib().tags.unassign(things.id('c.png'), 'a');
        await assign('c.png', ['a']);
        expect(await exportedTags('c.png')).toEqual(['Tag b', 'Tag c', 'Tag a']);
    });

    test('a duplicate keeps the order', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['b', 'a']);
        things.set('copy', (await (await post('/api/characters/duplicate', { character: idOf('c.png') })).json()).character);
        expect(await exportedTags('copy')).toEqual(['Tag b', 'Tag a']);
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
        await lib().tags.setUse(things.id('one.png'), 'a', true);
        await assign('two.png', ['a', 'b']);
        await lib().tags.setUse(things.id('two.png'), 'a', true);
        await lib().tags.setUse(things.id('two.png'), 'b', false);
        await assign('three.png', ['a']);
        expect((await lib().tags.delete('a', 'b')).mergedInto).toBe('b');
        await lib().tags.edit('b', { personal: true });
        expect(await overrides('one.png', 'two.png', 'three.png')).toEqual({ 'one.png': { b: true }, 'two.png': { b: false }, 'three.png': {} });
        expect(await exportedTags('one.png')).toEqual(['Tag b', 'Tag x']);
        expect(await exportedTags('two.png')).toEqual([]);
        await lib().tags.setUse(things.id('one.png'), 'x', false);
        expect(await overrides('one.png')).toEqual({ 'one.png': { b: true, x: false } });
    });

    test('a carried switch equal to the target default is dropped', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.setUse(things.id('c.png'), 'a', false);
        await lib().tags.edit('b', { personal: true });
        await lib().tags.delete('a', 'b');
        expect(await overrides('c.png')).toEqual({ 'c.png': {} });
        expect(await exportedTags('c.png')).toEqual([]);
    });
});

describe('backup and restore', () => {
    test('a backup holds the switches and the order; restoring brings them back', async () => {
        await makeTags(['a', 'b']);
        await writeCharacter('c.png');
        await assign('c.png', ['b', 'a']);
        await lib().tags.setUse(things.id('c.png'), 'a', false);
        const backup = await (await post('/api/tags/backup', {})).json();
        expect(backup.tag_map['c.png']).toEqual(['b', 'a']);
        expect(backup.tag_uses).toEqual({ 'c.png': { a: false } });
        await lib().tags.unassign(things.id('c.png'), 'a');
        await lib().tags.unassign(things.id('c.png'), 'b');
        const restored = await post('/api/tags/restore', { tags: backup.tags, tagMap: backup.tag_map, tagUses: backup.tag_uses, overwrite: false });
        expect(restored.status).toBe(200);
        expect(await overrides('c.png')).toEqual({ 'c.png': { a: false } });
        expect(await exportedTags('c.png')).toEqual(['Tag b']);
        expect((await post('/api/tags/restore', { tags: [], tagMap: {}, tagUses: [], overwrite: false })).status).toBe(400);
    });

    test('without overwrite a switch the character has stays', async () => {
        await makeTags(['a']);
        await writeCharacter('c.png');
        await assign('c.png', ['a']);
        await lib().tags.edit('a', { personal: true });
        await lib().tags.setUse(things.id('c.png'), 'a', true);
        await post('/api/tags/restore', { tags: [], tagMap: {}, tagUses: { 'c.png': { a: false } }, overwrite: false });
        expect(await overrides('c.png')).toEqual({ 'c.png': { a: true } });
        await post('/api/tags/restore', { tags: [], tagMap: {}, tagUses: { 'c.png': { a: false } }, overwrite: true });
        expect(await overrides('c.png')).toEqual({ 'c.png': {} });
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
        things.set('Drafted', (await response.json()).character);
        expect(await overrides('Drafted')).toEqual({ Drafted: { a: false } });
        expect(await exportedTags('Drafted')).toEqual(['Tag b']);
    });
});
