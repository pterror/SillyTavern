import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { loadEngine } from '../engine/load.js';
import { ChatEngine } from './chat-engine.js';
import { claimTabSession, heldByOther } from './session-presence.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'session-presence-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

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

for (const kind of ['native', 'wasm']) {
    test(`assigns a fresh tab the latest free session (${kind})`, async () => {
        const engine = loadEngine(kind === 'wasm' ? { platform: null } : {}).binding;
        const store = await engine.Store.open(path.join(root, `claim-${kind}`));
        const userRoot = `claim-${kind}`;
        try {
            const chats = await ChatEngine.open(store, people);
            const claim = (/** @type {string} */ token, /** @type {string | null} */ requestedSession = null) => claimTabSession({ root: userRoot, user, chats, requestedSession, token });

            const none = await claim('tab-zero-0');
            assert.equal(none.reused, false);
            assert.equal(await chats.sessionPosition(none.session), null);
            none.release();

            const [a] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [say('a')], actor: { user, session: S1 } })).node_ids;
            await chats.appendMessages({ tree: t, treeSpeaker: cara, after: a, contents: [say('b')], actor: { user, session: S2 } });

            const [one, two] = await Promise.all([claim('device-one'), claim('device-two')]);
            assert.deepEqual([one.session, two.session], [S2, S1]);
            const three = await claim('device-three');
            assert.ok(![S1, S2].includes(three.session));
            assert.deepEqual(await chats.pointer(three.session), await chats.pointer(S2));
            assert.deepEqual(await chats.sessionPosition(three.session), { length: 1, cursor: 1 });

            one.release();
            assert.equal(heldByOther(userRoot, S2), false);
            const reopened = await claim('device-four');
            assert.equal(reopened.session, S2);

            assert.equal((await claim('device-five', S2)).held, true);
            const reload = await claim('device-four', S2);
            assert.equal(reload.held, false);
            reload.release();
            for (const c of [two, three, reopened]) c.release();
        } finally {
            await store.close();
        }
    });

    test(`forks with the original history (${kind})`, async () => {
        const engine = loadEngine(kind === 'wasm' ? { platform: null } : {}).binding;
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

    test(`forks a position its source doesn't hold at the source's own place (${kind})`, async () => {
        const engine = loadEngine(kind === 'wasm' ? { platform: null } : {}).binding;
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
}
