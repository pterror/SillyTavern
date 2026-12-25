import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { chatContextOf, emptyUser, seedMessages, replyAsked } from '../tests/converted-user.fixture.js';
import { deleteCharacters } from './bin.js';
import { newSessionKey } from './chat-engine.js';
import { chatLorebooks } from './chat-links.js';
import { scopeNamesOf } from './endpoints/macros.js';
import { statementKey } from './held.js';
import { pointOfTab } from './message-writer.js';
import { userMessage } from './messages-as.js';
import { playedAt } from './played.js';
import { replySceneOf } from './reply-scene.js';
import { openSettingsDocument } from './settings-document.js';
import { settingsDocumentOf } from './settings-documents.js';

const user = await emptyUser('st-played-test-');
const { directories, store } = user;
globalThis.DATA_ROOT = user.dataRoot;
afterAll(() => user.close());
await openSettingsDocument(directories, 'u');
const document = /** @type {any} */ (settingsDocumentOf(directories));

const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name}, described`, extensions: {}, character_book: { name: `${name} lore`, entries: [{ id: 0, keys: [], content: `Lore of ${name}.`, constant: true, insertion_order: 1, enabled: true, extensions: {} }] } } });
const made = async (/** @type {string} */ name, /** @type {string[]} */ lists) => (await store.lib.writeCard({ avatar: `${name}.png`, lists }, card(name))).id;
const [ann, bob, cy] = [await made('Ann', ['personas']), await made('Bob', ['personas']), await made('Cy', ['personas'])];
await made('Rex', ['characters']);
const people = { avatar: 'Rex.png' };

const inUse = (/** @type {bigint | null} */ id) => document.statePlace({ level: 'user' }, id === null ? { delete: ['persona'] } : { set: { persona: String(id) } }, { actor: null });
const by = (/** @type {bigint | null} */ speaker, /** @type {number} */ n) => ({ name: speaker === null ? 'Old Me' : 'Someone', is_user: true, mes: `line ${n}`, send_date: n, extra: {}, speaker: speaker === null ? 'unknown' : String(speaker) });
const reply = (/** @type {number} */ n) => ({ name: 'Rex', is_user: false, mes: `reply ${n}`, send_date: n, extra: {} });

/** @param {Record<string, any>[]} messages */
async function chatOf(messages) {
    const session = newSessionKey();
    const ids = await seedMessages(store, people, null, messages, { session });
    const chat = await chatContextOf(user, people, session);
    const { speaker } = await replyAsked(user, people, { session });
    /** @returns {Promise<string[]>} whom the prompt, a draft's macros and the next message have; all are to agree */
    const names = async () => {
        const scene = await replySceneOf(directories, { speaker, chatContext: chat, nodeId: ids.at(-1) });
        const preview = await scopeNamesOf(directories, { chat });
        const next = await userMessage(chat, { text: 'next' });
        assert.equal(scene.persona.description, scene.persona.id === null ? '' : `${scene.name1}, described`);
        const books = await chatLorebooks(directories, store, await pointOfTab(chat), chat.tab);
        const lore = ['Rex lore', ...(scene.persona.id === null ? [] : [`${scene.name1} lore`])].sort();
        const readBooks = [...new Set(scene.worldInfoCandidates.map((/** @type {any} */ entry) => String(entry.book)))].map(BigInt);
        assert.deepEqual([...(await store.lib.bookNames(readBooks)).values()].sort(), lore);
        assert.deepEqual([...(await store.lib.bookNames(books)).values()].sort(), lore);
        return [scene.name1, preview.names.name1 ?? '', next.name];
    };
    return { chat, names, ids };
}

test('goes on as whom the nearest message says, past those that say nobody', async () => {
    await inUse(cy);
    const many = Array.from({ length: 40 }, (_, i) => (i % 2 ? reply(i + 10) : by(null, i + 10)));
    assert.deepEqual(await (await chatOf([by(ann, 1), by(bob, 2), reply(3), ...many])).names(), ['Bob', 'Bob', 'Bob']);
});

test('is the persona in use where no message says, and nobody without one', async () => {
    const { names, chat, ids } = await chatOf([by(null, 1), reply(2), by(null, 3)]);
    await inUse(cy);
    assert.deepEqual(await names(), ['Cy', 'Cy', 'Cy']);
    const { chat: messages } = await replySceneOf(directories, { chatContext: chat, nodeId: ids.at(-1) });
    assert.deepEqual(messages.map(({ name, speaker }) => [name, speaker === 'unknown'])[0], ['Old Me', true]);
    await inUse(null);
    assert.equal((await names())[0], 'Old Me');
    assert.equal((await playedAt(directories, { point: await pointOfTab(chat), tab: chat.tab })).id, null);
});

test('is whom the state says before any message, and passes over one that is gone', async () => {
    await inUse(cy);
    const { names, chat, ids } = await chatOf([by(ann, 1), by(bob, 2), by(null, 3)]);
    const statement = { set: { key: 'name', equals: 'persona' }, aspect: 'value', value: String(cy) };
    await store.chats.hold({ tree: chat.tree, at: /** @type {string} */ (ids.at(-1)), set: { [statementKey(/** @type {any} */ (statement))]: statement }, actor: { user: 'u' } });
    assert.deepEqual(await names(), ['Cy', 'Cy', 'Cy']);
    await deleteCharacters(store, directories, [cy], { along: {}, actor: { user: 'u' } });
    assert.deepEqual(await names(), ['Bob', 'Bob', 'Bob']);
    await deleteCharacters(store, directories, [bob], { along: {}, actor: { user: 'u' } });
    assert.deepEqual(await names(), ['Ann', 'Ann', 'Ann']);
    await deleteCharacters(store, directories, [ann], { along: {}, actor: { user: 'u' } });
    assert.deepEqual(await playedAt(directories, { point: await pointOfTab(chat), tab: chat.tab }), { id: null, from: null, level: 'here', gone: cy });
});
