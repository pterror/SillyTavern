import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { presentJson, presentKey, startOf } from './held.js';
import { TYPE } from './library-codes.js';

const { emptyUser } = await import('../tests/converted-user.fixture.js');
const { CHOOSING, DEFINITIONS, NotInLibrary, presentAt, presentIds, replyRulesOf } = await import('./present.js');

const user = await emptyUser('st-present-test-');
afterAll(() => user.close());
const { store: { lib } } = user;
const { store } = lib;
const USER = 1n;
await store.commit([{ kind: 'keyMap', user: USER, key: Buffer.from('u') }]);

/** @param {string} name */
async function character(name) {
    const avatar = `${name}.png`;
    const { id } = await lib.writeCard({ avatar }, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, first_mes: 'Hello.', extensions: {} } }));
    return id;
}
const [ada, bo, cy] = [await character('Ada'), await character('Bo'), await character('Cy')];

let change = 1000n;
/** @param {{ tree: bigint } | { message: bigint }} at @param {string} key @param {string} [value] */
const states = (at, key, value) => ({ kind: 'stateChange', id: change++, ...at, time: 1, author: 0, key, user: USER, ...(value === undefined ? {} : { value }) });
/** @param {{ character: bigint, muted?: boolean }[]} people */
async function history(people) {
    const tree = lib.nextId++;
    await store.commit([{ kind: 'entityCreate', entity: tree, type: TYPE.history, key: String(tree), added: 1 }, ...startOf(people).map(({ key, value }) => states({ tree }, key, value))]);
    return tree;
}
/** @param {bigint} id @param {bigint} tree @param {bigint} [parent] */
const message = (id, tree, parent) => ({ kind: 'messageAppend', id, owner: tree, time: 1, text: 'Hm.', flags: 1 << 18, user: USER, ...(parent === undefined ? {} : { parent }) });
const seen = (/** @type {import('./present.js').Present} */ present) => present.people.map(({ name, muted }) => (muted ? `${name} (muted)` : name));

test('those the start holds are present, in order, whoever speaks', async () => {
    const tree = await history([{ character: bo }, { character: ada, muted: true }]);
    const present = await presentAt(lib, { tree, at: null }, { speaker: ada });
    assert.deepEqual(seen(present), ['Bo', 'Ada (muted)']);
    assert.equal(present.several, true);
    assert.equal(present.title, 'Bo, Ada');
    assert.equal(present.speaker?.id, ada);
    assert.equal((await presentAt(lib, { tree, at: null })).speaker, null);
});

test('who joins or leaves does so from that point on, on that branch', async () => {
    const tree = await history([{ character: ada }]);
    await store.commit([message(1n, tree), message(2n, tree, 1n), message(3n, tree, 2n), message(4n, tree, 1n)]);
    await store.commit([states({ message: 2n }, presentKey(cy), presentJson(1)), states({ message: 3n }, presentKey(ada))]);
    const at = async (/** @type {bigint | null} */ point) => seen(await presentAt(lib, { tree, at: point }));
    assert.deepEqual([await at(null), await at(1n), await at(2n), await at(3n), await at(4n)], [['Ada'], ['Ada'], ['Ada', 'Cy'], ['Cy'], ['Ada']]);
});

test('someone asked to speak who isn\'t present doesn\'t become present', async () => {
    const tree = await history([{ character: ada }]);
    const present = await presentAt(lib, { tree, at: null }, { speaker: bo });
    assert.deepEqual([seen(present), present.speaker?.name, present.several], [['Ada'], 'Bo', false]);
});

test('a character in the recycle bin is no longer there, but the point still says so', async () => {
    const dee = await character('Dee');
    const tree = await history([{ character: dee }, { character: ada }]);
    await store.commit([{ kind: 'binned', entity: dee, time: 1 }]);
    assert.deepEqual(seen(await presentAt(lib, { tree, at: null })), ['Ada']);
    assert.deepEqual((await presentIds(store, { tree, at: null })).map(({ id }) => id), [dee, ada]);
    await assert.rejects(presentAt(lib, { tree, at: null }, { speaker: dee }), NotInLibrary);
    assert.equal((await presentAt(lib, { tree, at: null }, { speaker: dee, shown: true })).speaker, null);
});

test('outside a chat nobody is present', async () => {
    assert.deepEqual(await presentAt(lib, null), { people: [], several: false, title: '', speaker: null });
});

test('reply rules come from the settings, and from their defaults where a value is none of theirs', () => {
    assert.deepEqual(replyRulesOf({}), { choosing: CHOOSING.natural, allowSelf: false, definitions: { of: DEFINITIONS.speaker, prefix: '', suffix: '' }, automaticDelay: 5 });
    assert.deepEqual(replyRulesOf({
        'replies/choosing': { value: 'pooled' }, 'replies/allow_self': { value: true }, 'replies/definitions': { value: 'constructor' },
        'replies/definitions_prefix': { value: '<' }, 'replies/automatic_delay': { value: 9 },
    }), { choosing: CHOOSING.pooled, allowSelf: true, definitions: { of: DEFINITIONS.speaker, prefix: '<', suffix: '' }, automaticDelay: 9 });
});
