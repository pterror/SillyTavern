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
    const search = (/** @type {string} */ query, p = {}) =>
        chats.searchEnds({ tree: t, limit: 10, search: query, ...p });
    return { t, u2, search, found: async (/** @type {string} */ query) => (await search(query)).rows.map(nameOf) };
}

const nameOf = (/** @type {import('./chat-engine.js').ListRow} */ row) => row.bookmarks[0]?.name;

test('finds lines by words in them and by their names', async () => {
    const { t, u2, search, found } = await twoLines();
    for (const [query, names] of /** @type {[string, string[]][]} */ ([
        ['visiting', ['Morning visit']],
        ['how', ['Evening walk']],
        ['hello', ['Morning visit', 'Evening walk']],
        ['ORNING', ['Morning visit']],
        ['walk', ['Evening walk']],
        ['"how are"', ['Evening walk']],
        ['"are how"', []],
        ['brings how', []],
    ]))
        assert.deepEqual(await found(query), names, query);
    const first = await search('hello', { limit: 1 });
    assert.deepEqual([first.more, first.exact], [true, true]);
    const rest = await search('hello', { limit: 1, after: first.next });
    assert.deepEqual([...first.rows, ...rest.rows].map(nameOf), ['Morning visit', 'Evening walk']);

    await chats.editMessages({ tree: t, edits: [{ node_id: u2, patch: { mes: 'Just wandering.' } }], actor: one });
    assert.deepEqual([await found('wandering'), await found('visiting')], [['Morning visit'], []]);
});

test('finds parts of words by reading messages', async () => {
    const { search, found } = await twoLines();
    for (const [query, names] of /** @type {[string, string[]][]} */ ([
        ['isitin', ['Morning visit']],
        ['ISITIN', ['Morning visit']],
        ['ello', ['Morning visit', 'Evening walk']],
        ['isitin x', []],
        ['just visiti', ['Morning visit']],
        ['"just visiti"', ['Morning visit']],
        ['"just visiti', ['Morning visit']],
        ['-isitin', ['Morning visit']],
    ]))
        assert.deepEqual(await found(query), names, query);
    const mixed = await found('o');
    assert.equal(new Set(mixed).size, mixed.length, 'a line that is found in several ways is listed once');

    const names = [];
    /** @type {string | undefined} */
    let scanCursor;
    let reads = 0;
    do {
        const page = await search('isitin', { scanBytes: 0, scanCursor });
        names.push(...page.rows.map(nameOf));
        scanCursor = page.scanCursor;
        assert.equal(page.exact, scanCursor === undefined);
        reads++;
    } while (scanCursor && reads < 30);
    assert.equal(scanCursor, undefined);
    assert.ok(reads > 1);
    assert.deepEqual([...new Set(names)], ['Morning visit']);
    await assert.rejects(search('x', { scanCursor: 'nope' }), /invalid scan cursor/);
});

test('a bookmark of the start follows the first message, unless it is pinned', async () => {
    const { t, id, send } = await library.chat([cara], hers, one);
    for (const [name, mode] of /** @type {[string, number][]} */ ([
        ['Follows', MODE.following],
        ['Stays', MODE.pinned],
    ])) {
        assert.ok((await chats.createBookmark({ tree: t, node_id: null, name, mode, actor: one })).ok);
    }
    await send(null, ['Hello!']);
    assert.deepEqual(
        (await chats.bookmarks({ tree: t, limit: 10 })).rows.map((r) => [r.name, r.at]),
        [
            ['Follows', id['Hello!']],
            ['Stays', null],
        ],
    );
});
