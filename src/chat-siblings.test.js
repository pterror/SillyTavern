import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, says, userSays } from './chat-test-library.js';

const library = await chatLibrary('chat-siblings-test-');
afterAll(() => library.close());
const { chats } = library;
const ivy = await library.character('Ivy', [{ id: 5, text: 'Greeting 1' }, { id: 7, text: 'Greeting 2' }, { id: 9, text: 'Greeting 3' }]);
const you = await library.persona('You');
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000d1' };
const said = (/** @type {string} */ mes) => (mes.startsWith('u') ? userSays(you, 'You', mes) : says(ivy, 'Ivy', mes));
const places = (/** @type {any[]} */ messages) => messages.map(m => [m.mes, m.sibling_index, m.sibling_count]);

async function fresh() {
    const chat = await library.chat([ivy], said, a);
    return { ...chat, shown: async () => places(await library.line(chat.t, a)) };
}

test('greetings that are only on the card count as siblings', async () => {
    const { t, id, send, shown } = await fresh();
    const go = (/** @type {string | null} */ parent, /** @type {number} */ index) => chats.goToSibling({ tree: t, parent, index, actor: a });
    await send(null, ['Greeting 2', 'u1', 'b1']);
    await send('u1', ['b2']);
    assert.deepEqual(await shown(), [['Greeting 2', 1, 3], ['u1', 0, 1], ['b2', 1, 2]]);
    assert.deepEqual(await go(id.u1, 0), { ok: true, node_id: id.b1 });
    assert.deepEqual(await shown(), [['Greeting 2', 1, 3], ['u1', 0, 1], ['b1', 0, 2]]);

    assert.deepEqual(await go(null, 2), { ok: true, node_id: null });
    assert.deepEqual(await chats.pointer(a.session), { tree: t, at: null });
    assert.equal((await chats.cardChoice(t, { session: await library.sessionId(a), user: null }))?.id, 9);
    assert.deepEqual(await go(null, 1), { ok: true, node_id: id['Greeting 2'] });
    assert.deepEqual(await shown(), [['Greeting 2', 1, 3], ['u1', 0, 1], ['b1', 0, 2]], 'with the line last shown below it');

    assert.deepEqual(await go(id.u1, 2), { ok: false, reason: 'unknown node' });
    assert.deepEqual(await go(null, 3), { ok: false, reason: 'unknown node' });
});

test('siblings come with the lines below them', async () => {
    const { t, id, send } = await fresh();
    await send(null, ['Greeting 1', 'u1', 'b1', 'u2', 'b3']);
    await send('u1', ['b2']);
    const near = (/** @type {any[]} */ ...of) => chats.nearSiblings({ tree: t, of, actor: a });
    const lines = (/** @type {any} */ sides) => ({ before: sides.before && places(sides.before), after: sides.after && places(sides.after) });

    const [b2, opening, gone] = await near({ node_id: id.b2 }, { node_id: id['Greeting 1'] }, { node_id: '0190a1b2-0000-7000-8000-00000000dead' });
    assert.deepEqual(lines(b2), { before: [['b1', 0, 2], ['u2', 0, 1], ['b3', 0, 1]], after: null });
    assert.deepEqual(lines(opening), { before: [['Greeting 3', 2, 3]], after: [['Greeting 2', 1, 3]] }, 'before the first is the last');
    assert.equal(gone, null);

    const [greeting] = await near({ greeting: { card: ivy, id: 7 } });
    assert.deepEqual(lines(greeting), { before: [['Greeting 1', 0, 3], ['u1', 0, 1], ['b2', 1, 2]], after: [['Greeting 3', 2, 3]] });
    assert.equal(greeting?.after?.[0].greeting?.id, 9);
});

test('a tab goes to what is beside a message now', async () => {
    const { t, id, send, shown } = await fresh();
    const beside = (/** @type {any} */ of, /** @type {'before' | 'after'} */ side) => chats.goBeside({ tree: t, of, side, actor: a });
    await send(null, ['Greeting 1', 'u1', 'b1']);
    await send('u1', ['b2']);
    await send('u1', ['b3']);
    assert.deepEqual(await beside({ node_id: id.b3 }, 'before'), { ok: true, node_id: id.b2 });
    assert.equal((await chats.deleteSubtree({ tree: t, node_id: id.b1, actor: a })).ok, true);
    assert.deepEqual(await beside({ node_id: id.b2 }, 'before'), { ok: true, node_id: id.b3 }, 'before the first is the last');
    assert.deepEqual(await beside({ node_id: id.b3 }, 'after'), { ok: false, reason: 'no sibling' });
    assert.deepEqual(await shown(), [['Greeting 1', 0, 3], ['u1', 0, 1], ['b3', 1, 2]]);
    assert.deepEqual(await beside({ node_id: id.b1 }, 'after'), { ok: false, reason: 'unknown node' });

    assert.deepEqual(await beside({ node_id: id['Greeting 1'] }, 'after'), { ok: true, node_id: null });
    assert.deepEqual(await beside({ greeting: { card: ivy, id: 7 } }, 'before'), { ok: true, node_id: id['Greeting 1'] });
    const goTo = (/** @type {number} */ greeting) => chats.goToMessage({ tree: t, to: { greeting: { card: ivy, id: greeting } }, actor: a });
    assert.deepEqual(await goTo(9), { ok: true, node_id: null });
    assert.deepEqual(await goTo(5), { ok: false, reason: 'unknown node' }, 'it is a stored message');
});
