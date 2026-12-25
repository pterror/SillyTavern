import { EventEmitter } from 'node:events';
import { afterAll, describe, expect, mock, test } from 'bun:test';

import { getStringHash } from '../public/scripts/hash-utils.js';
import { linkListRecords } from './character-links.js';
import { startOf } from './held.js';
import { TYPE } from './library-codes.js';
import { References } from './world-info/references.js';
import { LOOSE } from './world-info/test-globals.js';
import { lorebookLibrary } from './world-info/test-lorebooks.js';

const { lib, lorebook, close } = await lorebookLibrary('chat-links-');
afterAll(close);

/** @type {Record<string, any>} */
const settings = { world_info_settings: { world_info: { globalSelect: ['Everywhere', 'Plain'] } }, persona: '' };
/** @type {((store: any) => void)[]} */
const opened = [];
const texts = { a: 'Ilse Varro lit the Lantern.', b: 'Rowan rode out of Vale past the lamp.' };
const store = {
    lib, handle: 'u', events: new EventEmitter(),
    chats: {
        landingOf: async () => null, messageIds: async () => [], externalIds: async () => [],
        displayedMessage: async (/** @type {bigint} */ _tree, /** @type {'a' | 'b'} */ id) => ({ mes: texts[id] }),
    },
};
const commit = lib.store.commit.bind(lib.store);
lib.store.commit = async (/** @type {object[]} */ records) => {
    const done = await commit(records);
    store.events.emit('commit', records);
    return done;
};
mock.module('./user-stores.js', () => ({ onUserStoreOpened: (/** @type {any} */ listener) => opened.push(listener), userStore: async () => store }));
mock.module('./settings-reads.js', () => ({ readSettingsFor: () => settings, settingsContextOf: async () => ({}) }));

const { CHAT_LINKS_EVENT, chatLinks, chatLinksSettled, chatLorebooks, chatReadsBook, linksOfTexts, lorebookChange } = await import('./chat-links.js');
opened.forEach(listener => listener(store));

const named = (/** @type {string[]} */ names, /** @type {string[]} */ keys = []) => ({ key: [...names, ...keys], content: '', extensions: { names } });
const harbour = await lorebook('Harbour', [named(['Ilse Varro']), named(['the Lantern'], ['lamp'])]);
const everywhere = await lorebook('Everywhere', [named(['Vale'])]);
const plain = await lorebook('Plain', [named([], ['Ilse'])]);
const elsewhere = await lorebook('Elsewhere', [named(['Rowan'])]);

const [alice, tree] = [lib.nextId++, lib.nextId++];
let change = 1_000_000n;
const state = (/** @type {string} */ key, /** @type {string | null} */ value) => ({ kind: 'stateChange', id: change++, tree, time: 0, author: 0, key, ...(value === null ? {} : { value }) });
await lib.store.commit([
    { kind: 'entityCreate', entity: alice, type: TYPE.character, key: 'alice.png', added: 0 }, ...linkListRecords(alice, [], [harbour.book]),
    { kind: 'entityCreate', entity: tree, type: TYPE.history, key: String(tree), added: 0 },
    ...startOf([{ character: alice }]).map(({ key, value }) => state(key, value)),
]);

const directories = /** @type {any} */ ({ root: '/nowhere' });
const start = { tree, at: null };
const chat = /** @type {any} */ ({ store, tree, session: { header: 's', user: 'u', reader: () => ({ user: 'u', session: 's' }) } });
const messages = [{ node_id: 'a', mes: texts.a }, { node_id: 'b', mes: texts.b }];

describe('lorebooks a chat reads', () => {
    test('are the selected ones and those of who is present, and one put into use until it no longer is', async () => {
        const reads = async () => new Set(await chatLorebooks(directories, /** @type {any} */ (store), start));
        const always = [everywhere.book, plain.book, harbour.book];
        expect(await reads()).toEqual(new Set(always));
        const put = async (/** @type {boolean} */ used) => {
            const { key, value } = lorebookChange(elsewhere.book, used);
            await lib.store.commit([state(key, value)]);
        };
        await put(true);
        expect(await reads()).toEqual(new Set([...always, elsewhere.book]));
        expect(await chatReadsBook(directories, /** @type {any} */ (store), tree, { user: 'u', session: 's' }, elsewhere.book)).toBe(true);
        await put(false);
        expect(await chatReadsBook(directories, /** @type {any} */ (store), tree, { user: 'u', session: 's' }, elsewhere.book)).toBe(false);
    });

    test('have those of the character the user plays', async () => {
        const plays = lib.nextId++;
        await lib.store.commit([{ kind: 'entityCreate', entity: plays, type: TYPE.character, key: 'me.png', added: 0 }, ...linkListRecords(plays, [], [elsewhere.book])]);
        settings.persona = String(plays);
        expect(await chatLorebooks(directories, /** @type {any} */ (store), start)).toContain(elsewhere.book);
        settings.persona = '';
    });
});

describe('links in messages', () => {
    const [ilse, lantern, vale] = [harbour.places[0], harbour.places[1], everywhere.places[0]].map(String);

    test('go from an entry\'s name to it, not from its other keys', async () => {
        const links = await chatLinks(directories, chat, messages);
        expect(links?.messages).toEqual({
            a: { of: getStringHash(texts.a), links: [[0, 10, ilse], [15, 26, lantern]], complete: true },
            b: { of: getStringHash(texts.b), links: [[18, 22, vale]], complete: true },
        });
        expect(links?.entries[ilse]).toEqual({ world: String(harbour.book), picture: null });
        expect(Object.keys(links?.entries ?? {}).sort()).toEqual([ilse, lantern, vale].sort());
    });

    test('of several texts share one bound on reads', async () => {
        const references = new References(lib, { defaults: LOOSE });
        const newestFirst = [{ nodeId: 'b', text: texts.b }, { nodeId: 'a', text: texts.a }];
        const books = [harbour.book, everywhere.book];
        expect(Object.keys((await linksOfTexts(references, books, newestFirst)).messages)).toEqual(['b', 'a']);
        const short = (await linksOfTexts(references, books, newestFirst, 12)).messages;
        expect([Object.keys(short), short.b.complete]).toEqual([['b'], false]);
        let reads = 0;
        for (const book of books) reads += /** @type {any} */ (await references.spans(book, 0n, texts.b)).reads;
        const whole = (await linksOfTexts(references, books, newestFirst, reads + 1)).messages;
        expect([Object.keys(whole), whole.b.complete]).toEqual([['b'], true]);
    });

    const pushedAfter = async (/** @type {() => Promise<unknown>} */ act) => {
        await chatLinks(directories, chat, messages, { adding: false });
        await chatLinksSettled();
        const pushed = new Promise(resolve => store.events.once(CHAT_LINKS_EVENT, resolve));
        await act();
        return /** @type {any} */ (await pushed).links;
    };

    test('are sent again when an entry gets another name', async () => {
        const links = await pushedAfter(() => lib.books.editEntryById(harbour.book, harbour.places[0], entry => ({ ...entry, ...named(['Ilse'], ['Ilse Varro']) })));
        expect(links.messages.a.links[0]).toEqual([0, 4, ilse]);
    });

    test('are sent again when an entry is deleted, and when a lorebook is put into use', async () => {
        const links = await pushedAfter(() => lib.books.removeEntry(harbour.book, harbour.places[0], 'delete'));
        expect(links.messages.a.links).toEqual([[15, 26, lantern]]);
        const { key, value } = lorebookChange(elsewhere.book, true);
        const more = await pushedAfter(() => lib.store.commit([state(key, value)]));
        expect(more.messages.b.links[0]).toEqual([0, 5, String(elsewhere.places[0])]);
    });
});
