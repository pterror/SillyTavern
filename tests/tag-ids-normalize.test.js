import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { emptyUser } from './converted-user.fixture.js';

const HIGH_BMP = 'tag\uE000';
const ASTRAL = 'tag\u{10000}';
const JS_SORTED = [ASTRAL, HIGH_BMP];

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;
beforeEach(async () => {
    user = await emptyUser('st-tag-ids-normalize-test-');
});

afterEach(() => user.close());

/** @param {string} name */
function card(name) {
    return JSON.stringify({ name, data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { world: '' } } });
}

/** @param {bigint} id */
async function readListRow(id) {
    return (await user.store.lib.rows([id]))[0].item;
}

const writeBob = async () => (await user.store.lib.writeCard({ avatar: 'Bob.png' }, card('Bob'))).id;

/**
 * @param {bigint} id
 * @param {string[]} tagIds
 */
async function assignTags(id, tagIds) {
    for (const tagId of tagIds) expect((await user.store.lib.tags.assign(id, tagId)).result).toBe('ok');
}

describe('list row tag_ids', () => {
    test('sorts tags assigned in any order', async () => {
        const bob = await writeBob();
        await assignTags(bob, ['tb', 'ta', 'tc']);
        expect((await readListRow(bob)).tag_ids).toEqual(['ta', 'tb', 'tc']);
    });

    test('sorts the tags of a batch-imported character', async () => {
        user.store.lib.beginBatch();
        /** @type {bigint} */
        let bob;
        try {
            bob = await writeBob();
            await assignTags(bob, ['tb', 'ta']);
        } finally {
            user.store.lib.endBatch();
        }
        expect((await readListRow(bob)).tag_ids).toEqual(['ta', 'tb']);
    });

    test('stores ids in JS order where SQLite orders them differently', async () => {
        const bob = await writeBob();
        await assignTags(bob, [HIGH_BMP, ASTRAL]);
        expect((await readListRow(bob)).tag_ids).toEqual(JS_SORTED);
    });
});
