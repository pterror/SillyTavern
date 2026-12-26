/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { characterActions } from './character-actions.fixture.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
let TYPE;
/** @type {typeof import('../src/character-card-parser.js')} */
let cardParser;
/** @type {Awaited<ReturnType<typeof characterActions>>} */
let actions;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    ({ TYPE } = await import('../src/library-codes.js'));
    cardParser = await import('../src/character-card-parser.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-characters-rename-test-');
    ({ directories } = user);
    actions = await characterActions(user);
});

afterEach(() => user.close());

/**
 * @param {string} avatar
 * @param {string} name
 * @param {boolean} pastMessages
 */
async function rename(avatar, name, pastMessages) {
    expect(await actions.act('characters.rename', { character: await fixture.characterIn(user.store, avatar), name, pastMessages })).toEqual({ changed: [] });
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

describe('characters.rename', () => {

    test('never changes date_added', async () => {
        const avatar = '11ee9c30-3aaa-7000-8000-000000000004.png';
        await seedCharacterWithFile(avatar);
        const before = await user.store.lib.character(BigInt(await fixture.characterIn(user.store, avatar)));

        await new Promise(resolve => setTimeout(resolve, 5));
        await rename(avatar, 'Renamed Again', false);

        const after = await user.store.lib.character(BigInt(await fixture.characterIn(user.store, avatar)));
        expect(after.added).toBe(before.added);
    });

    describe('past chat names', () => {
        const avatar = '11ee9c30-3aaa-7000-8000-000000000010.png';
        const wait = () => new Promise(resolve => setTimeout(resolve, 5));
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
            await rename(avatar, 'Second', false);
            await wait();
            const b = await say('b', a);
            expect(await messagesAt(b)).toEqual(['First', 'Second']);
            const card = await storedCard();
            expect(card.name).toBe('Second');
            expect(JSON.stringify(card)).not.toContain('history:name');
        });

        test('shows the new name everywhere after Yes', async () => {
            const a = await say('a', null, Date.now() - 10000);
            await rename(avatar, 'Second', true);
            await wait();
            const b = await say('b', a);
            expect(await messagesAt(b)).toEqual(['Second', 'Second']);
        });

        test('shows the newest name everywhere after chained renames', async () => {
            const a = await say('a', null, Date.now() - 10000);
            await rename(avatar, 'Second', false);
            await wait();
            const b = await say('b', a);
            await wait();
            await rename(avatar, 'Third', false);
            await wait();
            const c = await say('c', b);
            expect(await messagesAt(c)).toEqual(['First', 'Second', 'Third']);
            await wait();
            await rename(avatar, 'Fourth', true);
            expect(await messagesAt(c)).toEqual(['Fourth', 'Fourth', 'Fourth']);
        });

        test('survives a card edit and a reopen', async () => {
            const a = await say('a', null, Date.now() - 10000);
            await rename(avatar, 'Second', false);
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
            await rename(avatar, 'Second', false);
            await wait();
            await rename(avatar, 'Third', false);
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
