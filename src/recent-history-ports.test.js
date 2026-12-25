import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { deleteCharacters, emptyBin } from './bin.js';
import { userSays } from './chat-test-library.js';
import { writeUserImage } from './image-entities.js';
import { FIELD, HISTORY_PICTURE_FIELD, LISTS } from './library-codes.js';
import { recentHistoryPorts as ports } from './recent-history-ports.js';

/** @typedef {import('@st/recent-history/protocol').Place} Place */

const PNG = fs.readFileSync(path.join(import.meta.dirname, '../public/img/ai4.png'));
const HOME = '0190a1b2-0000-7000-8000-00000000000a';
const TAB = '0190a1b2-0000-7000-8000-00000000000b';
const actor = { user: 'u', session: TAB };
const DEFAULT_PICTURE = { url: 'img/ai4.png', still: null };

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let at;
/** @type {import('@st/server-ui').User} */
let user;
beforeEach(async () => {
    at = await emptyUser('st-recent-history-test-');
    user = { handle: 'u', directories: at.directories };
});
afterEach(() => at.close());

const context = (/** @type {string} */ session, /** @type {bigint | null} */ tree = null) => ({ user, session, actsFor: session, device: null, chat: tree === null ? null : { tree: String(tree) } });
const cardOf = (/** @type {string} */ name, extensions = {}) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', mes_example: '', first_mes: '', alternate_greetings: [], tags: [], extensions } });
/** @returns {Promise<bigint>} */
const character = async (/** @type {string} */ name, /** @type {object} */ options = {}) => (await at.store.lib.writeCard({ avatar: `${name.toLowerCase()}.png`, ...options }, cardOf(name))).id;
const start = async (/** @type {bigint[]} */ people) => (await at.store.chats.start({ people: people.map(id => ({ character: id })), actor })).tree;
/** @returns {Promise<string>} the last message's id */
async function send(/** @type {bigint} */ tree, /** @type {string[]} */ texts, /** @type {string | null} */ after = null) {
    const sent = await at.store.chats.appendMessages({ tree, after, contents: texts.map(text => userSays('nobody', 'User', text)), actor });
    assert.ok(sent.ok);
    return /** @type {string} */ (sent.node_ids.at(-1));
}
const ALL = /** @type {const} */ ({ of: 'all', search: '', character: null });
const entries = async (/** @type {Partial<import('@st/recent-history/server').Asked>} */ asked = {}) => (await ports.entries(context(HOME), { ...ALL, ...asked }, null, 50))?.entries ?? [];
const place = (/** @type {bigint} */ tree, /** @type {string} */ message) => ({ history: String(tree), at: message });
const describe = (/** @type {bigint} */ tree, /** @type {number} */ field, /** @type {string} */ text) => at.store.lib.store.commit([{ kind: 'textValue', entity: tree, field, text }]);

test('an entry says whom its chat has at the message, and what the chat is called', async () => {
    const [aria, ben] = [await character('Aria'), await character('Ben')];
    const tree = await start([aria, ben]);
    const message = await send(tree, ['one', 'two']);
    const [entry] = await entries();
    assert.equal(entry.message.nodeId, message);
    assert.deepEqual(entry.chat, {
        history: String(tree),
        name: null,
        people: [{ id: String(aria), name: 'Aria' }, { id: String(ben), name: 'Ben' }],
        picture: { images: [DEFAULT_PICTURE, DEFAULT_PICTURE], collage: true },
    });
    await describe(tree, FIELD.name, 'The inn');
    assert.equal((await entries())[0].chat.name, 'The inn');
});

test('a chat with nobody has no picture until it is given one', async () => {
    const tree = await start([]);
    await send(tree, ['alone']);
    assert.deepEqual((await entries())[0].chat.picture, { images: [], collage: false });
    await writeUserImage(at.store.lib, 'inn.png', PNG);
    await describe(tree, HISTORY_PICTURE_FIELD, 'inn.png');
    const { images, collage } = (await entries())[0].chat.picture;
    assert.equal(collage, false);
    assert.equal(images.length, 1);
    assert.match(images[0].url, /^\/thumbnail\/s[0-9a-f]{64}\.c120x180\.full\.webp$/);
});

test('a person\'s picture is cropped and has a still when animated', async () => {
    const aria = await character('Aria');
    await send(await start([aria]), ['hi']);
    await at.store.lib.writeCard(aria, cardOf('Aria', { avatar_crop: { x: 0, y: 0, width: 10, height: 10 } }), { avatarIdentityHash: 'a'.repeat(64), animatedHash: 'b'.repeat(64) });
    assert.deepEqual((await entries())[0].chat.picture, {
        images: [{ url: `/thumbnail/a${'b'.repeat(64)}.c120x180.0-0-10-10.webp`, still: `/thumbnail/s${'a'.repeat(64)}.c120x180.0-0-10-10.webp` }],
        collage: false,
    });
});

test('people whose characters are deleted keep their names, for good too', async () => {
    const [aria, ben] = [await character('Aria'), await character('Ben')];
    await send(await start([aria, ben]), ['hi']);
    const names = async () => (await entries())[0].chat.people.map((person) => person.name);
    await deleteCharacters(at.store, at.directories, [aria], {
        along: { alone: false, afterOthers: false, states: [], lorebooks: [] },
        actor,
    });
    assert.deepEqual(await names(), ['Aria', 'Ben']);
    await emptyBin(at.store, at.directories);
    assert.deepEqual(await names(), ['Aria', 'Ben']);
});

test('"from here" has the lines that begin as the tab\'s does', async () => {
    const tree = await start([await character('Aria')]);
    await send(tree, ['one']);
    const begun = await send(tree, ['two']);
    await send(tree, ['two, left'], begun);
    await send(tree, ['two, now'], begun);
    const list = async (/** @type {bigint | null} */ of) =>
        (await ports.entries(context(TAB, of), { ...ALL, of: 'line' }, null, 50))?.entries.map((e) => [
            e.message.text,
            e.others,
            e.current,
        ]);
    assert.deepEqual(await list(tree), [['two, now', 1, true]]);
    assert.equal(await list(null), undefined);
});

test('pins: newest first, with the message and bookmark as they are now, without what is in the bin', async () => {
    const tree = await start([await character('Aria')]);
    const first = await send(tree, ['one']);
    const second = await send(tree, ['two'], first);
    const other = await start([]);
    const elsewhere = await send(other, ['three']);
    const now = Date.now;
    let clock = 1_760_000_000_000;
    Date.now = () => (clock += 1000);
    try {
        for (const pinned of [place(tree, first), place(tree, second), place(other, elsewhere), place(tree, first)]) assert.equal(await ports.pin(context(HOME), pinned, true), null);
    } finally {
        Date.now = now;
    }
    assert.ok((await at.store.chats.createBookmark({ tree, node_id: second, name: 'Named', actor })).ok);
    const pinned = async () =>
        (await ports.pinned(context(HOME))).map((p) => [
            p.chat.history,
            p.message.text,
            ...p.bookmarks.map((b) => b.name),
        ]);
    assert.deepEqual(await pinned(), [
        [String(other), 'three'],
        [String(tree), 'two', 'Named'],
        [String(tree), 'one'],
    ]);

    assert.ok((await at.store.chats.deleteStart({ tree: other, actor })).ok);
    assert.equal(await ports.pin(context(HOME), place(tree, first), false), null);
    assert.deepEqual(await pinned(), [[String(tree), 'two', 'Named']]);
    assert.equal(await ports.pin(context(HOME), place(other, elsewhere), false), null, 'a pin to what is gone can be taken away');
});

test('only a message of the history can be pinned', async () => {
    const aria = await character('Aria');
    const tree = await start([aria]);
    const message = await send(tree, ['one']);
    const other = await start([]);
    assert.equal(await ports.pin(context(HOME), place(other, message), true), 'That message is gone.');
    assert.equal(await ports.pin(context(HOME), place(aria, message), true), 'What you were at is gone.');
    assert.deepEqual(await ports.pinned(context(HOME)), []);
});

test('a deleted line is no longer an entry', async () => {
    const tree = await start([]);
    const message = await send(tree, ['gone']);
    assert.ok((await at.store.chats.deleteLine({ tree, node_id: message, actor })).ok);
    assert.deepEqual(
        (await entries()).filter((entry) => entry.message.nodeId !== null),
        [],
    );
});

test('finds characters of both lists by name for a new chat', async () => {
    const aria = await character('Aria');
    const arno = await character('Arno', { lists: [LISTS.personas] });
    await character('Ben');
    assert.deepEqual(await ports.find(user, 'aria', 5), [{ id: String(aria), name: 'Aria' }]);
    assert.deepEqual(await ports.find(user, '', 2), [{ id: String(aria), name: 'Aria' }, { id: String(arno), name: 'Arno' }]);
});

test('a character limits the list, its searches and what is behind a row to what they are in', async () => {
    const [aria, ben] = [await character('Aria'), await character('Ben')];
    const alone = await send(await start([aria]), ['the ferry sinks']);
    const shared = await start([aria, ben]);
    const both = await send(shared, ['a ferry for two']);
    await send(await start([ben]), ['no ferry for her']);
    const of = async (/** @type {Partial<import('@st/recent-history/server').Asked>} */ asked) =>
        (await entries(asked)).map((entry) => entry.message.nodeId);
    assert.deepEqual(await of({ character: String(aria) }), [both, alone]);
    assert.deepEqual(await of({ character: String(aria), search: 'ferry' }), [both, alone]);
    assert.deepEqual(await of({ character: String(aria), search: 'sinks' }), [alone]);
    assert.deepEqual(await of({ character: String(aria), search: 'her' }), []);
    assert.equal((await of({ search: 'ferry' })).length, 3);
});

test('searching in many histories finds each line once, page by page', async () => {
    const people = [];
    for (let i = 0; i < 7; i++) people.push(await character(`C${i}`));
    for (let i = 1; i < 100; i++) await send(await start(people.filter((_, bit) => (i >> bit) & 1)), [i % 10 ? 'calm' : 'storm']);
    for (const person of [null, String(people[1])]) {
        const found = [];
        for (let before = null; ;) {
            const page = await ports.entries(context(HOME), { of: 'all', search: 'storm', character: person }, before, 3);
            assert.ok(page);
            found.push(...page.entries.map((entry) => entry.id));
            before = page.next;
            if (before === null) break;
        }
        assert.equal(new Set(found).size, found.length);
        assert.equal(found.length, [10, 20, 30, 40, 50, 60, 70, 80, 90].filter((i) => person === null || i & 2).length);
    }
});

test('imported messages are dated and ordered by when they were sent', async () => {
    const tree = await start([await character('Aria')]);
    const now = await send(tree, ['now']);
    const sent = '2024-03-01T10:00:00.000Z';
    const line = [{ contents: [{ ...userSays('nobody', 'User', 'long ago'), send_date: sent }], selected: 0 }];
    const imported = await at.store.chats.importLine({ tree: await start([]), name: null, messages: line, actor });
    assert.ok(imported.ok);
    const listed = (await entries()).filter((entry) => entry.message.nodeId !== null);
    assert.deepEqual(listed.map((entry) => entry.message.nodeId), [now, ...imported.node_ids]);
    assert.equal(listed[1].message.date, Date.parse(sent));
});
