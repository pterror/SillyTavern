import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { importMessages } from './chats-import.js';
import { openSettingsDocument } from './settings-document.js';

const user = await emptyUser('st-chats-import-test-');
globalThis.DATA_ROOT = user.dataRoot;
const { directories, store } = user;
await openSettingsDocument(directories, 'u');
afterAll(() => user.close());

/** @param {string} name */
const character = async name => String((await store.lib.writeCard({ avatar: `${name}.png` }, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, extensions: {} } }))).id);
const [nia, oda] = [await character('Nia'), await character('Oda')];

const session = crypto.randomUUID();
/** @param {string} text @param {{ character?: string, name?: string }} [of] @returns {Promise<any>} */
async function importChat(text, { character: with_ = nia, name = 'chat.jsonl' } = {}) {
    const file = path.join(user.root, crypto.randomUUID());
    fs.writeFileSync(file, text);
    const upload = { path: file, name, type: '', size: text.length };
    return importMessages(/** @type {any} */ ({ user: { handle: 'u', directories }, session, actsFor: session, device: null, chat: null, upload }), { character: with_ });
}
const chat = (/** @type {object[]} */ ...lines) => [{ user_name: 'User', character_name: 'Nia', chat_metadata: {} }, ...lines].map(line => JSON.stringify(line)).join('\n');
const textsAt = async (/** @type {{ history: string, message: string }} */ { history, message }) =>
    (await store.chats.load({ tree: BigInt(history), at: message }))?.messages.map(({ mes, name, speaker }) => [mes, name, speaker ?? null]);

test('a file becomes a line with the character, without a bookmark', async () => {
    const { outcome } = await importChat(chat({ name: 'Nia', is_user: false, mes: 'Imported hello.', send_date: 'x', extra: {} }));
    assert.deepEqual([outcome.ends.length, outcome.failed], [1, []]);
    assert.deepEqual(await textsAt(outcome.ends[0]), [['Imported hello.', 'Nia', nia]]);
    const tree = BigInt(outcome.ends[0].history);
    assert.deepEqual((await store.chats.bookmarks({ tree, limit: 5 })).rows, []);
    const again = await importChat(chat({ name: 'Nia', is_user: false, mes: 'Imported hello.', send_date: 'x', extra: {} }));
    assert.deepEqual(again.outcome.ends, outcome.ends, 'the same file isn\'t stored twice');
});

test('messages of files without names are the character\'s and those of whom the user plays', async () => {
    const ooba = JSON.stringify({ data_visible: [['Hello.', 'Hi.']] });
    const { outcome } = await importChat(ooba, { character: oda, name: 'chat.JSON' });
    assert.deepEqual((await textsAt(outcome.ends[0]))?.map(([mes, name]) => [mes, name]), [['Hello.', 'User'], ['Hi.', 'Oda']]);
});

test('what can\'t be read, or is for nobody, is refused before anything is stored', async () => {
    const before = (await store.chats.start({ people: [{ character: BigInt(oda) }], actor: { user: 'u', session: null } })).tree;
    for (const [text, of] of /** @type {[string, object][]} */ ([['not json', {}], ['{}', { name: 'a.json' }], [chat(), { name: 'a.txt' }]])) {
        assert.match((await importChat(text, of)).refused, /can be read/);
    }
    assert.match((await importChat(chat(), { character: '999999' })).refused, /gone/);
    assert.equal((await store.chats.start({ people: [{ character: BigInt(oda) }], actor: { user: 'u', session: null } })).tree, before);
});
