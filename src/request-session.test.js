import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { ChatEngine, defaultSessionKey, newSessionKey } from './chat-engine.js';
import { NoSession, requestSession, SessionHeaderMissing } from './request-session.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { ENGINE_KINDS, testEngine } from '../tests/util/test-engines.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'request-session-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const people = { speakers: async () => new Map(), byAvatar: async () => new Map() };
const tree = 7n;

/** @param {string | undefined} header */
const request = header => ({ get: (/** @type {string} */ n) => (n === 'X-ST-Session' ? header : undefined), user: { profile: { handle: 'u' } } });
people.owners = fakeOwners(people);

for (const kind of ENGINE_KINDS) {
    test(`resolves the session header, and makes no session for a request that has none (${kind})`, async () => {
        const engine = testEngine(kind);
        const store = await engine.Store.open(path.join(root, kind));
        try {
            const chats = await ChatEngine.open(store, people);

            await assert.rejects(requestSession(chats, request(undefined), tree), SessionHeaderMissing);

            const none = await requestSession(chats, request('none'), tree);
            assert.deepEqual(none.reader(), { user: 'u', session: null });
            assert.equal(none.identifier, defaultSessionKey('u', tree));
            assert.throws(() => none.actor(), NoSession);

            const tab = newSessionKey();
            const own = await requestSession(chats, request(tab), tree);
            assert.deepEqual(own.actor(), { user: 'u', session: tab });
            assert.equal((await chats.nameSession({ session: tab, name: 'Named', actor: own.actor() })).ok, true);

            assert.deepEqual(await chats.deleteSession(tab), { ok: true });
            const stale = await requestSession(chats, request(tab), tree);
            assert.deepEqual(stale.reader(), { user: 'u', session: null });
            assert.throws(() => stale.actor(), NoSession);
        } finally {
            await store.close();
        }
    });
}
