import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { baselineAfter, baselineOf, metadataChanges, replaceInPlace } from '../public/scripts/state-sync.js';
import { chatLibrary, says, userSays } from './chat-test-library.js';
import { lorebookKey, lorebookValue, presentKey } from './held.js';
import { TYPE } from './library-codes.js';

const library = await chatLibrary('chat-state-test-');
afterAll(() => library.close());
const { lib, store, chats } = library;
const [cara, you] = [await library.character('Cara'), await library.persona('You')];
const tabA = { user: 'ann', session: '0190a1b2-0000-7000-8000-0000000000a1' };
const tabB = { user: 'bea', session: '0190a1b2-0000-7000-8000-0000000000b2' };
const hers = (/** @type {string} */ mes, extra = {}) => says(cara, 'Cara', mes, extra);
const nextIds = () => store.chatQuery('nextIds', {});

/** A chat with one message, `at`. States are given without who is present. */
async function open() {
    const { t, id, send } = await library.chat([cara], x => hers(x), tabA);
    await send(null, ['Hello!']);
    const at = id['Hello!'];
    const stateAt = async (/** @type {string | null} */ node) => {
        const { [presentKey(cara)]: present, ...state } = /** @type {any} */ (await chats.stateAt({ tree: t, at: node })).state;
        assert.deepEqual(present, { order: 0 });
        return state;
    };
    return {
        t, at, send, id, stateAt, state: () => stateAt(at),
        hold: (/** @type {string | null} */ node, /** @type {Record<string, unknown>} */ set, /** @type {string[]} */ unset = [], actor = tabA) => chats.hold({ tree: t, at: node, set, unset, actor }),
        append: (/** @type {Record<string, any>[]} */ contents, /** @type {any[]} */ changes = [], p = {}) => chats.appendMessages({ tree: t, after: at, contents, changes, actor: tabA, ...p }),
        edit: (/** @type {string} */ node, /** @type {object} */ change) => chats.editMessages({ tree: t, edits: [{ node_id: node, ...change }], actor: tabA }),
        produced: async (/** @type {string} */ node) => (await store.chatQuery('produced', { messages: await chats.messageIds([node]) }))[0],
    };
}

test('two tabs that change different keys keep both', async () => {
    const { at, state, hold } = await open();
    await hold(at, { hp: 3 });
    await hold(at, { mp: 1 }, [], tabB);
    assert.deepEqual(await state(), { hp: 3, mp: 1 });
    await hold(at, { gold: 5 }, ['hp'], tabB);
    assert.deepEqual(await state(), { mp: 1, gold: 5 });
    const before = await nextIds();
    await hold(at, { mp: 1, gold: 5 }, ['nobody']);
    assert.deepEqual(await nextIds(), before, 'nothing changed, nothing written');
});

test('what a message holds applies from there on, over what the start holds', async () => {
    const { t, at, id, send, stateAt, hold } = await open();
    await send('Hello!', ['one', 'two']);
    await send('Hello!', ['other']);
    await hold(null, { scenario: 'An inn.', 'note:author': 'n' });
    await hold(id.one, { scenario: 'At sea.' }, ['note:author']);
    assert.deepEqual([await stateAt(null), await stateAt(at), await stateAt(id.other)], Array(3).fill({ scenario: 'An inn.', 'note:author': 'n' }));
    assert.deepEqual([await stateAt(id.one), await stateAt(id.two)], Array(2).fill({ scenario: 'At sea.' }));
    assert.deepEqual(await chats.revertStatements({ tree: t, at: id.one, keys: ['scenario'], actor: tabA }), { ok: true });
    assert.deepEqual(await stateAt(id.two), { scenario: 'An inn.' }, 'the start\'s applies again, and the note stays unset');
    assert.deepEqual(await hold('no-such-message', { scenario: 'x' }), { ok: false, reason: 'unknown message' });
    assert.equal(await chats.stateAt({ tree: t, at: 'no-such-message' }), null);
    const { hash } = /** @type {any} */ (await chats.stateAt({ tree: t, at }));
    assert.deepEqual(await chats.stateAt({ tree: t, at, ifHash: hash }), { unchanged: true });
});

test('a change can depend on what is held as it is written', async () => {
    const { t, at, state } = await open();
    const add = () => chats.hold({ tree: t, at, edit: held => ({ set: { count: Number(held.count ?? 0) + 1 }, unset: held.count === 2 ? ['first'] : [] }), set: { first: true }, actor: tabA });
    await Promise.all([add(), add()]);
    assert.deepEqual(await state(), { count: 2, first: true });
    await chats.hold({ tree: t, at, edit: held => ({ set: { count: Number(held.count) + 1 }, unset: ['first'] }), actor: tabA });
    assert.deepEqual(await state(), { count: 3 });
});

test('a point can link lorebooks', async () => {
    const { t, at, id, send, hold, stateAt } = await open();
    const [one, other] = [lib.nextId++, lib.nextId++];
    await store.commit([one, other].map(entity => ({ kind: 'entityCreate', entity, type: TYPE.book, key: `book-${entity}`, added: 0 })));
    await send('Hello!', ['one']);
    await hold(null, { [lorebookKey(one)]: lorebookValue(one) });
    await hold(at, { [lorebookKey(other)]: lorebookValue(other) });
    await hold(id.one, {}, [lorebookKey(one)]);
    assert.deepEqual(await stateAt(at), { [lorebookKey(one)]: lorebookValue(one), [lorebookKey(other)]: lorebookValue(other) });
    assert.deepEqual(await stateAt(id.one), { [lorebookKey(other)]: lorebookValue(other) });
    const loaded = /** @type {any} */ (await chats.load({ tree: t, at: id.one }));
    assert.equal(loaded.metadata[lorebookKey(other)], lorebookValue(other));
    const before = await nextIds();
    await hold(at, { [lorebookKey(other)]: lorebookValue(other) });
    assert.deepEqual(await nextIds(), before);
});

test('a reply that is written again keeps what each version changes', async () => {
    const { at, append, hold, stateAt, produced } = await open();
    const reply = hers('You find a coin.');
    const gain = [{ key: 'gold', value: 1 }, { key: 'scene', value: 'road' }];
    await hold(at, { scene: 'road' });
    const [r1] = (await append([reply], [gain], { sendKeys: ['k1'] })).node_ids;
    assert.deepEqual([await stateAt(r1), await stateAt(at)], [{ scene: 'road', gold: 1 }, { scene: 'road' }]);

    await hold(r1, { mood: 'glad' });
    const before = await nextIds();
    assert.deepEqual((await append([reply], [gain], { actor: tabB })).node_ids, [r1]);
    const after = await nextIds();
    assert.deepEqual([after.change, after.message], [before.change, before.message], 'what the user changed there makes it no other message');

    const [r2] = (await append([reply], [[{ key: 'gold', value: 2 }]])).node_ids;
    const [r3] = (await append([reply], [[]])).node_ids;
    assert.equal(new Set([r1, r2, r3]).size, 3);
    assert.deepEqual([await stateAt(r2), await stateAt(r3)], [{ scene: 'road', gold: 2 }, { scene: 'road' }]);
    assert.deepEqual((await append([reply], [[]])).node_ids, [r3]);
    assert.deepEqual((await append([reply], [[{ key: 'gold', value: 2 }]])).node_ids, [r2]);

    const settled = await nextIds();
    const again = await append([reply], [[{ key: 'gold', value: 9 }]], { sendKeys: ['k1'] });
    assert.deepEqual(again.already_stored, [r1]);
    assert.deepEqual(await nextIds(), settled);
    const chain = (await append([reply, userSays(you, 'You', 'I take it.')], [gain, [{ key: 'gold', value: 1 }, { key: 'took', value: true }]])).node_ids;
    assert.equal(chain[0], r1);
    assert.deepEqual(await stateAt(chain[1]), { scene: 'road', gold: 1, mood: 'glad', took: true });
    assert.deepEqual(await produced(chain[1]), [{ key: 'took', value: 'true' }]);
});

test('text, speaker, tool calls and what a message changes tell it from others', async () => {
    const { append, edit } = await open();
    const reply = hers('You find a coin.');
    const gold = (/** @type {number} */ value) => [[{ key: 'gold', value }]];
    const [r1] = (await append([reply], gold(1))).node_ids;
    const before = await nextIds();
    assert.deepEqual((await append([reply], gold(1))).node_ids, [r1]);
    assert.deepEqual(await nextIds(), before);
    const [r2] = (await append([reply], gold(2))).node_ids;
    assert.notEqual(r2, r1);

    const call = (/** @type {string} */ id, /** @type {string | null} */ result = null) => ({ ...says('nobody', 'System', 'Tool calls: roll', { tool_invocations: [{ id, name: 'roll', parameters: '{}', result }] }), is_system: true });
    const [c1] = (await append([call('c1')])).node_ids;
    assert.deepEqual((await append([call('c1')])).node_ids, [c1]);
    const [c2] = (await append([call('c2')])).node_ids;
    assert.notEqual(c2, c1);
    assert.deepEqual(await edit(c2, { content: call('c2', '4') }), { ok: true, applied: 1, rejected: [], sameTextSwipes: [] });

    const [r3] = (await append([hers('Nothing here.')])).node_ids;
    assert.equal((await edit(r3, { content: reply })).applied, 1, 'it changes nothing, the others do');
    const [r4] = (await append([hers('Nothing.')], gold(2))).node_ids;
    assert.deepEqual((await edit(r4, { content: reply })).rejected.map(r => r.same), [{ node_id: r2 }]);
});

test('a continued reply adds its changes to those it made', async () => {
    const { append, edit, stateAt, produced } = await open();
    const [r] = (await append([hers('You find')], [[{ key: 'gold', value: 1 }]])).node_ids;
    const edited = await edit(r, { content: hers('You find a coin.'), changes: [{ key: 'gold', value: 2 }, { key: 'scene', value: 'road' }] });
    assert.deepEqual(edited, { ok: true, applied: 1, rejected: [], sameTextSwipes: [] });
    assert.deepEqual(await stateAt(r), { gold: 2, scene: 'road' });
    assert.deepEqual(await produced(r), [{ key: 'gold', value: '1' }, { key: 'gold', value: '2' }, { key: 'scene', value: '"road"' }]);
    const before = await nextIds();
    assert.equal((await edit(r, { content: hers(''), changes: [{ key: 'gold', value: 3 }] })).rejected.length, 1);
    assert.equal((await nextIds()).change, before.change, 'a rejected edit changes nothing held');
});

test('two pages that each save what they changed keep both', async () => {
    const { at, state, hold } = await open();
    const page = async () => {
        /** @type {Record<string, any>} */
        const metadata = {};
        replaceInPlace(metadata, await state());
        return { metadata, baseline: baselineOf(metadata) };
    };
    const save = async (/** @type {Awaited<ReturnType<typeof page>>} */ p, /** @type {typeof tabA} */ actor) => {
        const changes = metadataChanges(p.metadata, p.baseline);
        if (!changes) return;
        await hold(at, changes.set, changes.unset, actor);
        p.baseline = baselineAfter(p.baseline, changes);
    };
    await hold(at, { note: 'n', hp: 3, mp: 1 });
    const [a, b] = [await page(), await page()];
    a.metadata.hp = 4;
    delete a.metadata.mp;
    b.metadata.gold = 7;
    b.metadata.note = 'm';
    await save(a, tabA);
    await save(b, tabB);
    assert.deepEqual(await state(), { note: 'm', hp: 4, gold: 7 });
    const before = await nextIds();
    await save(a, tabA);
    await save(b, tabB);
    assert.deepEqual(await nextIds(), before);
});
