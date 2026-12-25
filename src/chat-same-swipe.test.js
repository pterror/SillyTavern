import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says, userSays } from './chat-test-library.js';

const library = await chatLibrary('chat-same-swipe-test-');
afterAll(() => library.close());
const { chats, under } = library;
const ivy = await library.character('Ivy', [{ id: 5, text: 'Greeting 1' }, { id: 7, text: 'Greeting 2' }, { id: 9, text: 'Greeting 3' }]);
const namesake = await library.character('Ivy', [], null, 'ivy2.png');
const [you, alsoYou] = [await library.persona('You'), await library.persona('Me')];
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c1' };
const said = (/** @type {string} */ mes, extra = {}) => (mes.startsWith('u') ? userSays(you, 'You', mes, extra) : says(ivy, 'Ivy', mes, extra));

async function fresh() {
    const chat = await library.chat([ivy], x => said(x), a);
    const { t } = chat;
    return {
        ...chat,
        visible: () => library.lineTexts(t, a),
        below: (/** @type {string | null} */ node) => under(t, node),
        textOf: async (/** @type {string} */ node) => (await library.texts([node]))[0],
        edit: (/** @type {string} */ node, /** @type {string} */ mes, finished = true) => chats.editMessages({ tree: t, edits: [{ node_id: node, patch: { mes }, finished }], actor: a }),
        chosen: async () => chats.cardChoice(t, { session: await library.sessionId(a), user: null }),
        same: (/** @type {string | null} */ after, /** @type {Record<string, any>} */ content, typing = false) => chats.showSameSwipe({ tree: t, after, content, typing, actor: a }),
        /** Texts of the first messages, and whether each is only on a card. */
        offered: async () => (await chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 10 } })).swipes.map(x => [x.mes, x.node_id === null]),
        marks: async () => Object.fromEntries((await chats.bookmarks({ tree: t, limit: 10 })).rows.map(b => [b.name, b.at])),
        mark: async (/** @type {string} */ node, /** @type {string} */ name) => assert.ok((await chats.createBookmark({ tree: t, node_id: node, name, actor: a })).ok),
    };
}

test('a finished edit into the text of another swipe shows that swipe', async () => {
    const { t, id, send, visible, textOf, edit, below, same } = await fresh();
    await send(null, ['g']);
    await send('g', ['u1', 'b1', 'u2']);
    await send('u1', ['b1x']);

    const typed = await edit(id.b1x, 'b1', false);
    assert.deepEqual(typed.rejected, [{ node_id: id.b1x, reason: 'an alternative with this text already exists', same: { node_id: id.b1 } }]);
    assert.deepEqual(typed.sameTextSwipes, []);
    assert.equal(await textOf(id.b1x), 'b1x');
    assert.deepEqual(await visible(), ['g', 'u1', 'b1x']);

    const done = await edit(id.b1x, 'b1');
    assert.deepEqual([done.applied, done.rejected, done.sameTextSwipes], [0, [], [{ node_id: id.b1x, same: { node_id: id.b1 } }]]);
    assert.deepEqual(await below(id.u1), [id.b1]);
    assert.deepEqual(await visible(), ['g', 'u1', 'b1', 'u2']);
    assert.deepEqual((await edit(id.b1x, 'b1x!')).rejected, [{ node_id: id.b1x, reason: 'unknown node' }]);

    await send('u1', ['b1y']);
    for (const text of [' b1', 'b1 ', 'b1\n']) {
        const kept = await edit(id.b1y, text);
        assert.deepEqual([kept.applied, kept.sameTextSwipes], [1, []], `${JSON.stringify(text)} isn't "b1"`);
        assert.equal(await textOf(id.b1y), text);
    }

    await chats.goTo({ tree: t, node_id: id.b1y, actor: a });
    assert.equal(await same(id.u1, said('b1!')), null);
    assert.deepEqual(await same(id.u1, said('b1')), { node_id: id.b1 });
    assert.deepEqual(await visible(), ['g', 'u1', 'b1', 'u2']);
    assert.deepEqual(await below(id.u1), [id.b1, id.b1y]);
});

test('a swipe edited back into the one it was copied from leaves one', async () => {
    const { t, id, send, visible, edit, below } = await fresh();
    await send(null, ['g', 'u1', 'A']);
    const [copy] = (await chats.appendMessages({ tree: t, after: id.u1, contents: [said('B')], insertAt: { after: id.A }, actor: a })).node_ids;
    assert.deepEqual(await below(id.u1), [id.A, copy]);
    await edit(copy, 'A');
    assert.deepEqual(await below(id.u1), [id.A]);
    assert.deepEqual(await visible(), ['g', 'u1', 'A']);
});

test('what follows a merged swipe, and its bookmarks, move to the other', async () => {
    const { t, id, send, visible, edit, below, mark, marks } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'their end']);
    await send('b1', ['target child']);
    await send('u1', ['b1x', 'my child', 'my end']);
    await send('b1x', ['u2!', 'my other end']);
    await chats.goTo({ tree: t, node_id: id['my child'], actor: a });
    await mark(id['my end'], 'Continuation');
    await mark(id.b1x, 'Edited');
    assert.deepEqual(await visible(), ['g', 'u1', 'b1x', 'my child', 'my end']);

    await edit(id.b1x, 'b1');
    assert.deepEqual(await below(id.u1), [id.b1]);
    assert.deepEqual(await below(id.b1), [id.u2, id['target child'], id['my child'], id['u2!']]);
    assert.deepEqual(await visible(), ['g', 'u1', 'b1', 'my child', 'my end']);
    assert.deepEqual(await marks(), { Continuation: id['my end'], Edited: id.b1 });
});

test('equal replies below merged swipes merge too', async () => {
    const { t, id, send, visible, edit, below, mark, marks } = await fresh();
    await send(null, ['g', 'u1', 'b1', 'u2', 'their end']);
    await send('u1', ['b1x']);
    const [mine, end] = (await chats.appendMessages({ tree: t, after: id.b1x, contents: [said('u2'), said('my end')], actor: a })).node_ids;
    assert.notEqual(mine, id.u2);
    await mark(mine, 'Mine');

    await edit(id.b1x, 'b1');
    assert.deepEqual(await below(id.b1), [id.u2]);
    assert.deepEqual(await below(id.u2), [id['their end'], end]);
    assert.deepEqual(await visible(), ['g', 'u1', 'b1', 'u2', 'my end']);
    assert.deepEqual(await marks(), { Mine: id.u2 });
});

test('an opening edited into another stored one merges into it', async () => {
    const { id, send, visible, textOf, edit, below } = await fresh();
    await send(null, ['Own A']);
    await send(null, ['Own B', 'u1']);
    assert.deepEqual((await edit(id['Own B'], 'Own A', false)).rejected.map(r => r.same), [{ node_id: id['Own A'] }]);
    assert.deepEqual((await edit(id['Own B'], 'Own A')).sameTextSwipes, [{ node_id: id['Own B'], same: { node_id: id['Own A'] } }]);
    assert.deepEqual(await below(null), [id['Own A']]);
    assert.deepEqual(await visible(), ['Own A', 'u1']);

    await send(null, ['Own C']);
    const spaced = await edit(id['Own C'], 'Own A ');
    assert.deepEqual([spaced.applied, spaced.sameTextSwipes, await textOf(id['Own C'])], [1, [], 'Own A ']);
});

test('an opening edited into a greeting of the card, with nothing after it, isn\'t stored', async () => {
    const { id, send, visible, textOf, edit, below, chosen, offered } = await fresh();
    const before = await offered();
    await send(null, [said('Greeting 2, edited', { greeting_id: 7 })]);
    const done = await edit(id['Greeting 2, edited'], 'Greeting 2');
    assert.deepEqual([done.applied, done.sameTextSwipes], [0, [{ node_id: id['Greeting 2, edited'], same: { greeting_id: 7, speaker: String(ivy) } }]]);
    assert.deepEqual([await below(null), await visible(), await offered()], [[], [], before]);
    assert.deepEqual(await chosen(), { card: ivy, id: 7, epoch: 0 });

    await send(null, [said('Greeting 2, again', { greeting_id: 7 })]);
    const spaced = await edit(id['Greeting 2, again'], 'Greeting 2 ');
    assert.deepEqual([spaced.applied, spaced.sameTextSwipes, await textOf(id['Greeting 2, again'])], [1, [], 'Greeting 2 ']);
});

test('an opening edited into a greeting of the card takes the chat below it along', async () => {
    const { id, send, visible, edit, below, chosen, offered, mark, marks } = await fresh();
    await send(null, [said('Greeting 2, edited', { greeting_id: 7 }), 'u1', 'b1']);
    await send('u1', ['b1x']);
    await mark(id.b1x, 'Branch');
    await mark(id['Greeting 2, edited'], 'Opening');

    const { applied, sameTextSwipes } = await edit(id['Greeting 2, edited'], 'Greeting 2');
    const [held, ...others] = await below(null);
    assert.notEqual(held, id['Greeting 2, edited']);
    assert.deepEqual([applied, sameTextSwipes, others], [0, [{ node_id: id['Greeting 2, edited'], same: { node_id: held } }], []]);
    const [{ mes, extra }] = await library.read([held]);
    assert.deepEqual([mes, extra.greeting_id], ['Greeting 2', 7]);
    assert.deepEqual(await visible(), ['Greeting 2', 'u1', 'b1x']);
    assert.deepEqual(await below(held), [id.u1]);
    assert.deepEqual(await marks(), { Branch: id.b1x, Opening: held });
    assert.deepEqual(await offered(), [['Greeting 1', true], ['Greeting 2', false], ['Greeting 3', true]]);
    assert.equal(await chosen(), null);
});

test('text typed over a greeting of the card shows the opening that has it', async () => {
    const { id, send, visible, below, chosen, same } = await fresh();
    await send(null, ['Own A']);
    const from = (/** @type {number} */ greeting, /** @type {string} */ mes) => said(mes, { greeting_id: greeting });
    const second = { greeting_id: 7, speaker: String(ivy) };
    for (const unlike of ['Greeting 1', 'Own A ', ' Greeting 2']) assert.equal(await same(null, from(5, unlike)), null, unlike);

    assert.deepEqual(await same(null, from(5, 'Own A'), true), { node_id: id['Own A'] });
    assert.deepEqual(await same(null, from(5, 'Greeting 2'), true), second);
    assert.deepEqual(await visible(), ['Own A'], 'typing moves nothing');

    assert.deepEqual(await same(null, from(5, 'Greeting 2')), second);
    assert.deepEqual([await visible(), await chosen()], [[], { card: ivy, id: 7, epoch: 0 }]);
    assert.deepEqual(await same(null, from(9, 'Own A')), { node_id: id['Own A'] });
    assert.deepEqual([await visible(), await below(null)], [['Own A'], [id['Own A']]]);

    await send(null, [said('Greeting 3', { greeting_id: 9 })]);
    assert.deepEqual(await same(null, from(5, 'Greeting 3')), { node_id: id['Greeting 3'] });
});

test('messages of different speakers stay apart, whatever their names', async () => {
    const { id, send, visible, textOf, edit, same } = await fresh();
    await send(null, ['g']);
    for (const mine of [userSays(you, 'You', 'hi'), userSays(alsoYou, 'You', 'hi there'), userSays(you, 'You', 'hello')]) await send('g', [mine]);
    const other = await edit(id['hi there'], 'hi');
    assert.deepEqual([other.applied, other.sameTextSwipes, await textOf(id['hi there'])], [1, [], 'hi']);
    assert.deepEqual((await edit(id.hello, 'hi')).sameTextSwipes, [{ node_id: id.hello, same: { node_id: id.hi } }]);
    assert.deepEqual(await visible(), ['g', 'hi']);

    await send('hi', [says(namesake, 'Ivy', 'b1')]);
    await send('hi', ['b2']);
    assert.equal(await same(id.hi, said('b1')), null);
    assert.deepEqual(await same(id.hi, says(namesake, 'Ivy', 'b1')), { node_id: id.b1 });
    const character = await edit(id.b2, 'b1');
    assert.deepEqual([character.applied, character.sameTextSwipes, await textOf(id.b2)], [1, [], 'b1']);
});

test('only its character says a greeting of the card', async () => {
    const { id, send, visible, textOf, edit, chosen, same } = await fresh();
    await send(null, [userSays(you, 'You', 'Mine')]);
    await send(null, [says(namesake, 'Ivy', 'Theirs')]);
    assert.deepEqual([(await edit(id.Mine, 'Greeting 2')).sameTextSwipes, await textOf(id.Mine)], [[], 'Greeting 2']);
    assert.deepEqual([(await edit(id.Theirs, 'Greeting 3')).sameTextSwipes, await textOf(id.Theirs)], [[], 'Greeting 3']);
    assert.equal(await same(null, userSays(alsoYou, 'Me', 'Greeting 2', { greeting_id: 5 })), null);
    assert.deepEqual([await visible(), await chosen()], [['Greeting 3'], null]);
});

test('a greeting with other whitespace is an edited one, in its place', async () => {
    const { id, send, edit, offered } = await fresh();
    await send(null, [said(' Greeting 2\n', { greeting_id: 7 })]);
    assert.deepEqual((await library.read([id[' Greeting 2\n']]))[0].extra, { greeting_id: 7 });
    const around = (/** @type {string} */ mes) => [['Greeting 1', true], [mes, false], ['Greeting 2', true], ['Greeting 3', true]];
    assert.deepEqual(await offered(), around(' Greeting 2\n'));
    await edit(id[' Greeting 2\n'], 'Greeting 3 ');
    assert.deepEqual(await offered(), around('Greeting 3 '));
});

test('sending what is there already finds it by text and speaker', async () => {
    const { t, id, send } = await fresh();
    const append = async (/** @type {Record<string, any>} */ content, after = id.g) => (await chats.appendMessages({ tree: t, after, contents: [content], actor: a })).node_ids[0];
    await send(null, ['g']);
    const first = await append(userSays(you, 'You', 'u1'));
    assert.equal(await append(userSays(you, 'Renamed', 'u1')), first);
    const nodes = new Set([first]);
    for (const other of [userSays(alsoYou, 'You', 'u1'), userSays('unknown', 'You', 'u1'), userSays('unknown', 'Me', 'u1'), userSays('nobody', 'You', 'u1'), says(you, 'You', 'u1')]) {
        const node = await append(other);
        assert.equal(await append(other), node);
        nodes.add(node);
    }
    assert.equal(nodes.size, 6, 'the name tells apart only who isn\'t a character');
});

test('a message put between two is the equal one there', async () => {
    const { t, id, send } = await fresh();
    await send(null, ['g']);
    await send('g', ['u1', 'b1']);
    await send('g', ['x']);
    const graft = async (/** @type {Record<string, any>} */ content) => /** @type {any} */ (await chats.graftMessage({ tree: t, after: id.g, before: id.u1, content, actor: a })).node_id;
    assert.equal(await graft(says(ivy, 'Renamed', 'x')), id.x);
    assert.notEqual(await graft(says(namesake, 'Ivy', 'x')), id.x);
});

test('an added opening is found by text and speaker', async () => {
    const { t } = await fresh();
    const add = async (/** @type {Record<string, any>} */ content) => (await chats.addFirstMessages({ tree: t, contents: [content], actor: { user: a.user } })).node_ids[0];
    const hi = await add(said('Hi'));
    assert.equal(await add(says(ivy, 'Renamed', 'Hi')), hi);
    const mine = await add(userSays(you, 'You', 'Hi'));
    assert.equal(await add(userSays(you, 'Renamed', 'Hi')), mine);
    assert.equal(new Set([hi, mine, await add(says(namesake, 'Ivy', 'Hi')), await add(userSays(alsoYou, 'You', 'Hi'))]).size, 4);
});

test('an import finds messages by text and speaker', async () => {
    const { t, below } = await fresh();
    const imported = async (/** @type {Record<string, any>[]} */ ...contents) => {
        const messages = contents.map(content => ({ contents: [content], selected: 0 }));
        return /** @type {any} */ (await chats.importLine({ tree: t, name: null, messages, actor: a })).node_ids;
    };
    const [g1, u1] = await imported(said('g'), userSays(you, 'You', 'u1'));
    assert.deepEqual(await imported(says(ivy, 'Renamed', 'g'), userSays(you, 'Renamed', 'u1')), [g1, u1]);
    const [g2, u2] = await imported(says(namesake, 'Ivy', 'g'), userSays(alsoYou, 'You', 'u1'));
    const [g3, u3] = await imported(said('g'), userSays(alsoYou, 'You', 'u1'));
    assert.equal(g3, g1);
    assert.deepEqual([await below(null), await below(g1), await below(g2)], [[g1, g2], [u1, u3], [u2]]);
});
