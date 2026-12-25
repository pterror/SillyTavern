import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { MODE } from './chat-engine.js';
import { chatLibrary, says, userSays } from './chat-test-library.js';

const library = await chatLibrary('chat-search-test-');
afterAll(() => library.close());
const { chats } = library;
const [cara, you] = [await library.character('Cara'), await library.persona('You')];
const [one, two, three] = [1, 2, 3].map(n => ({ user: 'tester', session: `0190a1b2-0000-7000-8000-0000000000a${n}` }));
const hers = (/** @type {string} */ mes) => says(cara, 'Cara', mes);
const mine = (/** @type {string} */ mes) => userSays(you, 'You', mes);

/** Two named lines that part after "Hi Cara.": "Morning visit", where tab one is, and "Evening walk", where tab two is. */
async function twoLines() {
    const { t, id, send } = await library.chat([cara], hers, one);
    await send(null, ['Hello there!', mine('Hi Cara.'), 'How are you?']);
    await send('Hi Cara.', ['What brings you here?', mine('Just visiting.')]);
    const [u1, b1, u2] = [id['Hi Cara.'], id['How are you?'], id['Just visiting.']];
    await chats.goTo({ tree: t, node_id: b1, actor: two });
    await chats.goTo({ tree: t, node_id: u1, actor: three });
    for (const [node_id, name, actor] of /** @type {[string, string, typeof one][]} */ ([[u2, 'Morning visit', one], [b1, 'Evening walk', two]])) {
        assert.ok((await chats.createBookmark({ tree: t, node_id, name, mode: MODE.pinned, actor })).ok);
    }
    const search = (/** @type {string} */ query, p = {}) => chats.searchChatList({ tree: t, limit: 10, search: query, ...p });
    return { t, b1, u2, search, found: async (/** @type {string} */ query) => (await search(query)).rows.map(r => r.name) };
}

test('lists where tabs are under the names of bookmarks there', async () => {
    const { t, b1, u2 } = await twoLines();
    const list = async () => (await chats.chatList({ tree: t, limit: 10 })).rows;
    const rows = await list();
    assert.deepEqual(rows.map(r => [r.kind, r.name, r.at]), [['at', 'Evening walk', b1], ['at', 'Morning visit', u2]]);
    assert.equal(rows[1].last_mes, 'Just visiting.');
    const paged = [];
    for (let after; ;) {
        const page = await chats.chatList({ tree: t, limit: 1, after });
        paged.push(...page.rows.map(r => r.name));
        if (!page.more) break;
        after = page.next;
    }
    assert.deepEqual(paged, ['Evening walk', 'Morning visit']);

    await chats.goTo({ tree: t, node_id: null, actor: one });
    const left = [['group', 'Morning visit', u2], ['at', 'Evening walk', b1]];
    assert.deepEqual((await list()).map(r => [r.kind, r.name, r.at]), left, 'a line that no tab shows stays listed');
    await chats.createBookmark({ tree: t, node_id: null, name: 'Blank', actor: two });
    assert.deepEqual((await list()).map(r => [r.kind, r.name, r.at]), [['bookmark', 'Blank', null], ...left]);
});

test('finds lines by words in them and by their names', async () => {
    const { t, u2, search, found } = await twoLines();
    for (const [query, names] of /** @type {[string, string[]][]} */ ([
        ['visiting', ['Morning visit']], ['how', ['Evening walk']], ['hello', ['Evening walk', 'Morning visit']], ['ORNING', ['Morning visit']],
        ['walk', ['Evening walk']], ['"how are"', ['Evening walk']], ['"are how"', []], ['brings how', []],
    ])) assert.deepEqual(await found(query), names, query);
    const first = await search('hello', { limit: 1 });
    assert.deepEqual([first.more, first.exact], [true, true]);
    const rest = await search('hello', { limit: 1, after: first.next });
    assert.deepEqual([...first.rows, ...rest.rows].map(r => r.name), ['Evening walk', 'Morning visit']);

    await chats.editMessages({ tree: t, edits: [{ node_id: u2, patch: { mes: 'Just wandering.' } }], actor: one });
    assert.deepEqual([await found('wandering'), await found('visiting')], [['Morning visit'], []]);
});

test('finds parts of words by reading messages', async () => {
    const { t, search, found } = await twoLines();
    for (const [query, names] of /** @type {[string, string[]][]} */ ([
        ['isitin', ['Morning visit']], ['ISITIN', ['Morning visit']], ['ello', ['Evening walk', 'Morning visit']], ['isitin x', []],
        ['just visiti', ['Morning visit']], ['"just visiti"', ['Morning visit']], ['"just visiti', ['Morning visit']], ['-isitin', ['Morning visit']],
    ])) assert.deepEqual(await found(query), names, query);
    const mixed = await found('o');
    assert.equal(new Set(mixed).size, mixed.length, 'a line that is found in several ways is listed once');

    const names = [];
    /** @type {string | undefined} */
    let scanCursor;
    let reads = 0;
    do {
        const page = await search('isitin', { scanBytes: 0, scanCursor });
        names.push(...page.rows.map(r => r.name));
        scanCursor = page.scanCursor;
        assert.equal(page.exact, scanCursor === undefined);
        reads++;
    } while (scanCursor && reads < 30);
    assert.equal(scanCursor, undefined);
    assert.ok(reads > 1);
    assert.deepEqual([...new Set(names)], ['Morning visit']);
    await assert.rejects(chats.searchChatList({ tree: t, search: 'x', limit: 1, scanCursor: 'nope' }), /invalid scan cursor/);
});

test('a bookmark of the start follows the first message, unless it is pinned', async () => {
    const { t, id, send } = await library.chat([cara], hers, one);
    const mark = async (/** @type {object} */ p) => /** @type {any} */ (await chats.createBookmark({ tree: t, node_id: null, name: 'Empty chat', actor: one, ...p }));
    const [empty, pinned] = [await mark({}), await mark({ suggested: true, mode: MODE.pinned })];
    assert.deepEqual([empty.name, pinned.name], ['Empty chat', 'Empty chat (2)']);
    const marks = async () => (await chats.bookmarks({ tree: t, limit: 10 })).rows.map(r => [r.name, r.at]);
    assert.deepEqual(await marks(), [['Empty chat', null], ['Empty chat (2)', null]]);
    assert.deepEqual((await chats.chatList({ tree: t, limit: 10 })).rows.map(r => [r.bookmark, r.name, r.at, r.message_count]), [
        [String(pinned.bookmark), 'Empty chat (2)', null, 0], [String(empty.bookmark), 'Empty chat', null, 0],
    ]);
    const rename = (/** @type {bigint} */ tree) => chats.changeBookmark({ tree, bookmark: String(pinned.bookmark), change: { name: 'Kept' } });
    assert.deepEqual(await rename(t), { ok: true, name: 'Kept' });
    assert.equal((await rename(await library.history([cara]))).ok, false, 'it is a bookmark of another history');
    await send(null, ['Hello!']);
    assert.deepEqual(await marks(), [['Empty chat', id['Hello!']], ['Kept', null]]);
});
