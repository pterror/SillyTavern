import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatLibrary, userSays } from './chat-test-library.js';
import { claimTabSession, heldByOther } from './session-presence.js';

const library = await chatLibrary('session-presence-test-');
afterAll(() => library.close());
const { chats } = library;
const cara = await library.character('Cara', [{ id: 0, text: 'Hello' }, { id: 1, text: 'Welcome back' }]);
const you = await library.persona('You');
const user = 'u';
let sessions = 0;
const newSession = () => `0190a1b2-0000-7000-8000-${String(++sessions).padStart(12, '0')}`;

/** A new history that a new tab is in. */
async function fresh() {
    const actor = { user, session: newSession() };
    return { ...await library.chat([cara], mes => userSays(you, 'You', mes), actor), actor, from: actor.session };
}

const forked = async (/** @type {string} */ from, /** @type {{ length: number, cursor: number }} */ position) => {
    const done = /** @type {any} */ (await chats.forkSession({ from, ...position, user }));
    assert.equal(done.ok, true);
    return /** @type {string} */ (done.session);
};

test('a session is held by one tab', async () => {
    const [root, session] = ['claim', newSession()];
    const claim = (/** @type {string} */ token) => claimTabSession({ root, session, token });
    const first = await claim('tab-one-1');
    assert.equal(first.held, false);
    assert.equal(heldByOther(root, session, 'tab-one-1'), false);
    assert.equal((await claim('tab-two-2')).held, true);
    const reload = await claim('tab-one-1');
    assert.equal(reload.held, false);
    first.release();
    reload.release();
    assert.equal(heldByOther(root, session), false);
    const next = await claim('tab-two-2');
    assert.equal(next.held, false);
    next.release();
});

test('a fork has its source\'s steps up to there, and goes its own way', async () => {
    const { t, id, send, actor, from } = await fresh();
    await send(null, ['a', 'b', 'c']);
    assert.equal((await chats.step({ back: true, actor })).ok, true);
    const position = await chats.sessionPosition(from);
    assert.deepEqual(position, { length: 3, cursor: 2 });

    const fork = await forked(from, /** @type {any} */ (position));
    assert.deepEqual(await chats.sessionPosition(fork), position);
    assert.deepEqual(await chats.pointer(fork), { tree: t, at: id.b });
    assert.equal((await chats.step({ back: false, actor: { user, session: fork } })).ok, true);
    assert.deepEqual(await chats.pointer(fork), { tree: t, at: id.c });
    assert.deepEqual(await chats.pointer(from), { tree: t, at: id.b });

    await chats.goTo({ tree: t, node_id: null, actor: { user, session: fork } });
    await chats.goTo({ tree: t, node_id: id.c, actor });
    assert.deepEqual([await chats.pointer(fork), await chats.pointer(from)], [{ tree: t, at: null }, { tree: t, at: id.c }]);
    assert.deepEqual([await chats.sessionPosition(fork), await chats.sessionPosition(from)], [{ length: 4, cursor: 4 }, { length: 4, cursor: 4 }]);

    const earlier = await forked(from, { length: 3, cursor: 2 });
    assert.deepEqual(await chats.pointer(earlier), { tree: t, at: id.b });
    assert.deepEqual(await chats.forkSession({ from: newSession(), length: 0, cursor: 0, user }), { ok: false, reason: 'unknown session' });
    await chats.deleteSession(from);
    assert.deepEqual(await chats.sessionPosition(earlier), { length: 3, cursor: 2 });
    assert.equal((await chats.step({ back: true, actor: { user, session: earlier } })).ok, true);
    assert.deepEqual(await chats.pointer(earlier), { tree: t, at: id.a });
});

test('a fork from a position its source doesn\'t have is where the source is', async () => {
    const { t, id, send, from } = await fresh();
    await send(null, ['a', 'b']);
    for (const position of [{ length: 9, cursor: 9 }, { length: 2, cursor: 0 }, { length: 2, cursor: 3 }]) {
        const fork = await forked(from, position);
        assert.deepEqual(await chats.sessionPosition(fork), { length: 2, cursor: 2 });
        assert.deepEqual(await chats.pointer(fork), { tree: t, at: id.b });
    }
});

test('a fork of a tab in a history in the recycle bin is there once that is restored', async () => {
    const { t, id, send, actor, from } = await fresh();
    await send(null, ['a']);
    const position = /** @type {any} */ (await chats.sessionPosition(from));
    const { item } = /** @type {any} */ (await chats.deleteStart({ tree: t, actor }));
    const fork = await forked(from, position);
    assert.equal(await chats.pointer(fork), null);
    await library.restore(item);
    assert.deepEqual(await chats.pointer(fork), { tree: t, at: id.a });
});

test('a fork at the start shows the greeting its source chose', async () => {
    const { t, actor, from } = await fresh();
    const shown = async (/** @type {string} */ session) => {
        const { swipes, default_index, offset } = await chats.firstMessageSwipes({ tree: t, actor: { user, session } });
        return swipes[default_index - offset]?.mes ?? null;
    };
    await chats.chooseCardGreeting({ tree: t, greeting: { card: cara, id: 1 }, actor });
    assert.equal(await shown(from), 'Welcome back');
    const fork = await forked(from, { length: 0, cursor: 0 });
    assert.deepEqual(await chats.pointer(fork), { tree: t, at: null });
    assert.equal(await shown(fork), 'Welcome back');
    await chats.deleteSession(from);
    await chats.deleteSession(fork);
    assert.equal(await shown(newSession()), 'Welcome back', 'what this user chose last holds for a new tab');
});
