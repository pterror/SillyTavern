import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { ChatEngine } from './chat-engine.js';
import { claimTabSession, heldByOther } from './session-presence.js';
import { fakeOwners } from './chat-test-people.js';
import { storeCardGreetings, storedGreetingModel } from './chat-test-cards.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { ENGINE_KINDS, testEngine } from '../tests/util/test-engines.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'session-presence-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const cara = { id: 1n, name: 'Cara', avatar: 'cara.png' };
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(ids.filter(id => id === cara.id).map(id => [id, cara])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(avatars.filter(a => a === cara.avatar).map(a => [a, cara])),
};
people.owners = fakeOwners(people);
const t = 1n;
const user = 'u';
const S1 = '0190a1b2-0000-7000-8000-000000000001';
const S2 = '0190a1b2-0000-7000-8000-000000000002';
const say = (/** @type {string} */ mes) => ({ name: 'You', is_user: true, is_system: false, send_date: '2025-10-10T10:00:00.000Z', mes, extra: {} });

test('heldByOther: session held by its tab token only', async () => {
    const userRoot = 'claim';
    const claim = (/** @type {string} */ token) => claimTabSession({ root: userRoot, session: S2, token });
    const first = await claim('tab-one-1');
    assert.equal(first.held, false);
    assert.equal(heldByOther(userRoot, S2, 'tab-one-1'), false);
    assert.equal((await claim('tab-two-2')).held, true);
    const reload = await claim('tab-one-1');
    assert.equal(reload.held, false);
    first.release();
    reload.release();
    assert.equal(heldByOther(userRoot, S2), false);
    const next = await claim('tab-two-2');
    assert.equal(next.held, false);
    next.release();
});

for (const kind of ENGINE_KINDS) {
    test(`forks with the original history (${kind})`, async () => {
        const engine = testEngine(kind);
        const store = await engine.Store.open(path.join(root, `fork-${kind}`));
        try {
            const chats = await ChatEngine.open(store, people);
            const actor = { user, session: S1 };
            const [a, b, c] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [say('a'), say('b'), say('c')], actor })).node_ids;
            assert.equal((await chats.step({ back: true, actor })).ok, true);
            const position = await chats.sessionPosition(S1);
            assert.deepEqual(position, { length: 3, cursor: 2 });

            const dup = await chats.forkSession({ from: S1, ...position, user });
            assert.equal(dup.ok, true);
            const fork = /** @type {any} */ (dup).session;
            assert.deepEqual(await chats.sessionPosition(fork), position);
            assert.deepEqual(await chats.pointer(fork), { tree: t, at: b });
            assert.equal((await chats.step({ back: false, actor: { user, session: fork } })).ok, true);
            assert.deepEqual(await chats.pointer(fork), { tree: t, at: c });
            assert.deepEqual(await chats.pointer(S1), { tree: t, at: b });

            await chats.goTo({ tree: t, node_id: null, actor: { user, session: fork } });
            await chats.goTo({ tree: t, node_id: c, actor });
            assert.deepEqual(await chats.pointer(fork), { tree: t, at: null });
            assert.deepEqual(await chats.pointer(S1), { tree: t, at: c });
            assert.deepEqual(await chats.sessionPosition(fork), { length: 4, cursor: 4 });
            assert.deepEqual(await chats.sessionPosition(S1), { length: 4, cursor: 4 });

            const restored = await chats.forkSession({ from: S1, length: 3, cursor: 2, user });
            const r = /** @type {any} */ (restored).session;
            assert.deepEqual(await chats.sessionPosition(r), { length: 3, cursor: 2 });
            assert.deepEqual(await chats.pointer(r), { tree: t, at: b });

            assert.deepEqual(await chats.forkSession({ from: S2, length: 0, cursor: 0, user }), { ok: false, reason: 'unknown session' });
            await chats.deleteSession(S1);
            assert.deepEqual(await chats.sessionPosition(r), { length: 3, cursor: 2 });
            assert.equal((await chats.step({ back: true, actor: { user, session: r } })).ok, true);
            assert.deepEqual(await chats.pointer(r), { tree: t, at: a });
        } finally {
            await store.close();
        }
    });

    test(`forkSession: out-of-range position forks at the source pointer (${kind})`, async () => {
        const engine = testEngine(kind);
        const store = await engine.Store.open(path.join(root, `fork-stale-${kind}`));
        try {
            const chats = await ChatEngine.open(store, people);
            const actor = { user, session: S1 };
            const [, b] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [say('a'), say('b')], actor })).node_ids;
            for (const position of [{ length: 9, cursor: 9 }, { length: 2, cursor: 0 }, { length: 2, cursor: 3 }]) {
                const forked = /** @type {any} */ (await chats.forkSession({ from: S1, ...position, user }));
                assert.equal(forked.ok, true, JSON.stringify(position));
                assert.deepEqual(await chats.sessionPosition(forked.session), { length: 2, cursor: 2 });
                assert.deepEqual(await chats.pointer(forked.session), { tree: t, at: b });
            }
        } finally {
            await store.close();
        }
    });

    test(`forkSession: a fork at the root shows the card greeting its source chose (${kind})`, async () => {
        const engine = testEngine(kind);
        const store = await engine.Store.open(path.join(root, `fork-greeting-${kind}`));
        try {
            const chats = await ChatEngine.open(store, { ...people, greetingModel: storedGreetingModel(store) });
            await storeCardGreetings(store, cara, { greetings: [{ id: 0, text: 'Hello' }, { id: 1, text: 'Welcome back' }], defaultId: 0 });
            const shown = async (/** @type {string} */ session) => {
                const o = await chats.firstMessageSwipes({ tree: t, actor: { user, session } });
                return o.swipes[o.default_index - o.offset]?.mes ?? null;
            };
            await chats.chooseCardGreeting({ tree: t, greeting: { card: t, id: 1 }, actor: { user, session: S1 } });
            assert.equal(await shown(S1), 'Welcome back');
            const forked = /** @type {any} */ (await chats.forkSession({ from: S1, length: 0, cursor: 0, user }));
            assert.equal(forked.ok, true);
            assert.deepEqual(await chats.pointer(forked.session), { tree: t, at: null });
            assert.equal(await shown(forked.session), 'Welcome back');
            await chats.deleteSession(S1);
            await chats.deleteSession(forked.session);
            assert.equal(await shown(S2), 'Welcome back', 'a new tab after the choosing tab closed');
        } finally {
            await store.close();
        }
    });
}
