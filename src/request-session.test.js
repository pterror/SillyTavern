import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { defaultSessionKey, newSessionKey } from './chat-engine.js';
import { chatLibrary } from './chat-test-library.js';
import { NoSession, requestSession, SessionHeaderMissing } from './request-session.js';

const library = await chatLibrary('request-session-test-');
afterAll(() => library.close());
const { chats } = library;
const tree = await library.history([await library.character('Cara')]);

/** @param {string | undefined} header */
const request = header => ({ get: (/** @type {string} */ n) => (n === 'X-ST-Session' ? header : undefined), user: { profile: { handle: 'u' } } });

test('resolves the session header; none without one', async () => {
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
});
