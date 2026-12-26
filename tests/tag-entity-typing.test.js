/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-tag-entity-typing-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {string} avatar
 * @returns {Promise<string>} its id
 */
async function seedCharacter(avatar) {
    const name = avatar.replace(/\.png$/, '');
    const cardJson = JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
    return String((await user.store.lib.writeCard({ avatar }, cardJson)).id);
}

const seedHistory = () => fixture.writeHistory(user.store.lib, { name: 'Trio' });
const assign = async (/** @type {string} */ id, /** @type {string} */ tagId) => (await user.store.lib.tags.assign(BigInt(id), tagId)).result;
const tagsOf = async (/** @type {string[]} */ ...ids) => user.store.lib.tags.tagIdsFor(ids.map(BigInt));

describe('characters and histories', () => {
    test('each has its own tags, and lists find it by them', async () => {
        const [character, history] = [await seedCharacter('Alice.png'), await seedHistory()];
        expect([await assign(character, 'char-tag'), await assign(history, 'history-tag')]).toEqual(['ok', 'ok']);
        expect(await tagsOf(character, history)).toEqual({ [character]: ['char-tag'], [history]: ['history-tag'] });

        const listed = async (/** @type {string} */ tag) => (await user.store.lib.query({ within: { characters: true, histories: true }, tags: { include: [tag] }, includeTotal: true }))
            .rows.map((/** @type {any} */ r) => [r.type, r.id, r.item.tag_ids]);
        expect(await listed('char-tag')).toEqual([['character', character, ['char-tag']]]);
        expect(await listed('history-tag')).toEqual([['history', history, ['history-tag']]]);
    });

    test('a history\'s tag is taken off again', async () => {
        const history = await seedHistory();
        await assign(history, 'tag1');
        await user.store.lib.tags.unassign(BigInt(history), 'tag1');
        expect(await tagsOf(history)).toEqual({ [history]: [] });
    });

    test('nothing else takes a tag', async () => {
        const { book } = await user.store.lib.books.create('Lore', { name: 'Lore', entries: {} });
        expect([await assign('99999', 'tag1'), await assign(String(book), 'tag1')]).toEqual(['not_found', 'not_found']);
    });
});
