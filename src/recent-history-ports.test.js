import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { write as writeCardIntoPng } from './character-card-parser.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { recentHistoryPorts } from './recent-history-ports.js';

const stores = await import('./user-stores.js');
const { loadEngine } = await import('../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
afterAll(() => stores.closeUserStores());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const handle = 'u';
const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Aria', data: { name: 'Aria', first_mes: '', alternate_greetings: [], extensions: {} } });
const avatar = 'aria.png';
const HOME = '0190a1b2-0000-7000-8000-00000000000a';
const TAB = '0190a1b2-0000-7000-8000-00000000000b';

async function newStore() {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-recent-history-test-'));
    const directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), root, files: path.join(root, 'user', 'files') };
    for (const dir of [directories.characters, directories.chats, directories.files]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(directories.characters, avatar), writeCardIntoPng(fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'ai4.png')), card));
    const store = await stores.userStore(directories, handle);
    await store.lib.writeCard(directories, avatar, card);
    /** @type {import('@st/server-ui').User} */
    const user = { handle, directories: /** @type {any} */ (directories) };
    const context = (/** @type {string} */ session) => ({ user, session, actsFor: session, device: null, chat: null });
    const [tree] = await store.people.trees([{ avatar }]);
    const treeSpeaker = (await store.people.byAvatar([avatar])).get(avatar) ?? null;
    /** Sends `texts` in the session's chat, each after the last. */
    const send = async (/** @type {string} */ session, /** @type {string[]} */ texts) => {
        const done = await store.chats.appendMessages({ tree, treeSpeaker, after: (await store.chats.pointer(session))?.at ?? null, contents: texts.map(mes => ({ name: 'User', is_user: true, mes })), actor: { user: handle, session } });
        assert.ok(done.ok);
    };
    const entries = async () => (await recentHistoryPorts.entries(context(HOME), 'all', null, 50))?.entries ?? [];
    return { user, context, send, entries };
}

test('pins are kept per account, the latest pinned first, and read as their messages are now', async () => {
    const { context, send, entries } = await newStore();
    await send(TAB, ['one', 'two']);
    const [entry, other] = await entries();
    assert.ok(entry && !other);
    await recentHistoryPorts.pin(context(HOME), { avatar }, entry.message.nodeId, true);
    assert.equal(await recentHistoryPorts.rename(context(HOME), { avatar }, entry.message.nodeId, 'Named'), null);
    const pinned = await recentHistoryPorts.pinned(context(HOME));
    assert.deepEqual(pinned.map(p => [p.message.text, p.label, p.chat.name]), [['two', 'Named', 'Aria']]);
    assert.equal((await entries())[0].label, 'Named');
    await recentHistoryPorts.pin(context(HOME), { avatar }, entry.message.nodeId, false);
    assert.deepEqual(await recentHistoryPorts.pinned(context(HOME)), []);
});

test('a line deleted from recent history is gone from it', async () => {
    const { context, send, entries } = await newStore();
    await send(TAB, ['gone']);
    const [entry] = await entries();
    assert.equal(await recentHistoryPorts.deleteLine(context(HOME), { avatar }, entry.message.nodeId), null);
    assert.deepEqual(await entries(), []);
});

test('finds characters by name for a new chat', async () => {
    const { user } = await newStore();
    assert.deepEqual(await recentHistoryPorts.find(user, 'character', 'ari', 5), [{ owner: { avatar }, name: 'Aria' }]);
    assert.deepEqual(await recentHistoryPorts.find(user, 'character', '', 5), [{ owner: { avatar }, name: 'Aria' }]);
    assert.deepEqual(await recentHistoryPorts.find(user, 'group', '', 5), []);
});

test('entries and pins carry their character\'s thumbnail, its still and its crop', async () => {
    const { user, context, send, entries } = await newStore();
    await send(TAB, ['hi']);
    const [entry] = await entries();
    assert.deepEqual(entry.chat.avatar, { images: [{ url: 'img/ai4.png', still: null }], collage: false });

    const { lib } = await stores.userStore(/** @type {any} */ (user.directories), handle);
    const cropped = JSON.parse(card);
    cropped.data.extensions.avatar_crop = { x: 0, y: 0, width: 10, height: 10 };
    await lib.writeCard(user.directories, avatar, JSON.stringify(cropped), { avatarIdentityHash: 'a'.repeat(64), animatedHash: 'b'.repeat(64) });
    const crop = '0-0-10-10';
    const shown = { images: [{ url: `/thumbnail/a${'b'.repeat(64)}.c120x180.${crop}.webp`, still: `/thumbnail/s${'a'.repeat(64)}.c120x180.${crop}.webp` }], collage: false };
    assert.deepEqual((await entries())[0].chat.avatar, shown);
    await recentHistoryPorts.pin(context(HOME), { avatar }, entry.message.nodeId, true);
    assert.deepEqual((await recentHistoryPorts.pinned(context(HOME)))[0].chat.avatar, shown);
});
