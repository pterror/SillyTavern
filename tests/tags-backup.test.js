import { describe, test, expect, beforeAll, beforeEach, afterEach, jest } from 'bun:test';

import { NamedThings } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {NamedThings} */
let things;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/tag-ports.js').tagPorts} */
let tagPorts;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    ({ tagPorts } = await import('../src/tag-ports.js'));
});

beforeEach(async () => {
    things = new NamedThings();
    user = await fixture.emptyUser('st-tags-backup-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @param {string} avatar */
function cardJson(avatar) {
    const name = avatar.replace(/\.png$/, '');
    return JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
}

/** @param {string} avatar */
async function seedCharacter(avatar) {
    things.set(avatar, (await user.store.lib.writeCard({ avatar }, cardJson(avatar))).id);
}

/** @param {string} name */
async function seedHistory(name) {
    things.set(name, await fixture.writeHistory(user.store.lib, { name }));
}

/**
 * @param {string} name
 * @param {string[]} tagIds
 */
async function assign(name, tagIds) {
    for (const tagId of tagIds) expect((await user.store.lib.tags.assign(things.id(name), tagId)).result).toBe('ok');
}

/** @returns {Promise<any>} */
const backup = async () => JSON.parse(await tagPorts({ nameStylesOf: () => ({}), sortWritten() {} }).backup(/** @type {any} */ ({ handle: 'u', directories: user.directories })));

describe('tagPorts.backup', () => {
    test('includes every tag and every entity\'s tags', async () => {
        for (const id of ['a', 'b', 'c']) {
            expect((await user.store.lib.tags.create({ id, name: `Tag ${id}` })).rejected).toEqual([]);
        }
        await seedCharacter('Alice.png');
        await seedCharacter('Bob.png');
        await seedCharacter('Carol.png');
        await seedHistory('Trio');
        await assign('Alice.png', ['a', 'b']);
        await assign('Bob.png', ['c']);
        await assign('Trio', ['a']);

        const body = await backup();
        expect(body.tags.map(tag => tag.id).sort()).toEqual(['a', 'b', 'c']);
        expect(body.tag_map).toEqual({ 'Alice.png': ['a', 'b'], 'Bob.png': ['c'], [`history-${things.id('Trio')}`]: ['a'] });
    });

    test('merges an entity spanning several batches into one entry', async () => {
        await seedCharacter('Alice.png');
        await seedCharacter('Bob.png');
        const many = Array.from({ length: 1500 }, (_, i) => `t${String(i).padStart(4, '0')}`);
        const restored = await user.store.lib.tags.restore({ tags: many.map(id => ({ id, name: id })), tagMap: { 'Alice.png': many }, overwrite: false });
        expect(restored?.undefinedTagIds).toEqual([]);
        await assign('Bob.png', ['t0001']);

        const body = await backup();
        expect(body.tag_map['Alice.png']).toEqual(many);
        expect(body.tag_map['Bob.png']).toEqual(['t0001']);
        expect(Object.keys(body.tag_map).sort()).toEqual(['Alice.png', 'Bob.png']);
    });

    test('replaces a deleted tag with its merge target', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        for (const id of ['x', 'y', 'd']) {
            expect((await user.store.lib.tags.create({ id, name: id })).rejected).toEqual([]);
        }
        await seedCharacter('Alice.png');
        await seedCharacter('Bob.png');
        await assign('Alice.png', ['x']);
        await assign('Bob.png', ['d', 'y']);
        await user.store.lib.tags.delete('x', 'y');
        await user.store.lib.tags.delete('d', null);

        const body = await backup();
        expect(body.tags.map(tag => tag.id)).toEqual(['y']);
        expect(body.tag_map).toEqual({ 'Alice.png': ['y'], 'Bob.png': ['y'] });
    });

    test('returns an empty backup for an empty store', async () => {
        const body = await backup();
        expect(body).toEqual({ tags: [], tag_map: {}, tag_uses: {} });
    });
});
