import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { ChatEngine, defaultSessionKey } from './chat-engine.js';
import { requestSession, SessionHeaderMissing } from './request-session.js';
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
    test(`resolves the session header, making a session for a request that has none (${kind})`, async () => {
        const engine = testEngine(kind);
        const store = await engine.Store.open(path.join(root, kind));
        try {
            const chats = await ChatEngine.open(store, people);

            await assert.rejects(requestSession(chats, request(undefined), tree), SessionHeaderMissing);

            const fresh = await requestSession(chats, request('none'), tree);
            assert.deepEqual(fresh.reader(), { user: 'u', session: null });
            assert.equal(fresh.identifier, defaultSessionKey('u', tree));
            const made = /** @type {string} */ (fresh.actor().session);
            assert.equal(fresh.actor().session, made);
            assert.equal(fresh.identifier, made);
            assert.equal((await chats.nameSession({ session: made, name: 'Made', actor: fresh.actor() })).ok, true);

            const own = await requestSession(chats, request(made), tree);
            assert.deepEqual(own.actor(), { user: 'u', session: made });

            assert.deepEqual(await chats.deleteSession(made), { ok: true });
            const stale = await requestSession(chats, request(made), tree);
            assert.deepEqual(stale.reader(), { user: 'u', session: null });
            assert.notEqual(stale.actor().session, made);
        } finally {
            await store.close();
        }
    });
}
