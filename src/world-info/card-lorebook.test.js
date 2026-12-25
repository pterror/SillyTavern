import { afterAll, expect, test } from 'bun:test';

import { computeContentIdentityHash } from '../card-identity-hash.js';
import { characterLinks } from '../character-links.js';
import { HASH } from '../library-codes.js';
import { lorebookLibrary } from './test-lorebooks.js';

const { lib, close } = await lorebookLibrary('card-lorebook-');
afterAll(close);

/**
 * @param {string} content of the only entry of its lorebook
 * @param {string} [description]
 */
const card = (content, description = 'Keeps the lamp.') => ({
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
        name: 'Ilse', description, personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', creator_notes: '', system_prompt: '',
        post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: { world: 'Lamp' },
        character_book: { name: 'Lamp', extensions: {}, entries: [{ id: 0, keys: ['lamp'], content, extensions: {}, enabled: true, insertion_order: 1 }] },
    },
});
const contents = async (/** @type {bigint} */ book) => Object.values(/** @type {any} */ (await lib.books.readById(book)).entries).map(entry => entry.content);

test('a card written over a character links its lorebook in place of the old one, which is kept', async () => {
    const { id } = await lib.writeCard({ avatar: 'ilse.png' }, JSON.stringify(card('Old.')));
    const mainOf = async () => /** @type {bigint} */ (characterLinks(await lib.character(id)).main);
    const old = await mainOf();
    await lib.writeCard(id, JSON.stringify(card('New.')));
    const now = await mainOf();
    expect(now).not.toBe(old);
    expect([await contents(old), await contents(now)]).toEqual([['Old.'], ['New.']]);
});

test('a card that differs only in its lorebook is found as the same character', async () => {
    const { id } = await lib.writeCard({ avatar: 'other.png' }, JSON.stringify(card('Old.', 'Another.')));
    expect(await lib.findByHash(HASH.identity, computeContentIdentityHash(card('New.', 'Another.')))).toBe(id);
    expect(await lib.findByHash(HASH.identity, computeContentIdentityHash(card('Old.', 'A third.')))).toBeNull();
    await lib.linkBook(id, null);
    expect(await lib.findByHash(HASH.identity, computeContentIdentityHash(card('New.', 'Another.')))).toBe(id);
});
