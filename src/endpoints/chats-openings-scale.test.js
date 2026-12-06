import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

import express from 'express';

import { write as writeCard } from '../character-card-parser.js';
import '../fetch-patch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { router } = await import('./chats.js');
const { writeAllSettings } = await import('../settings-store.js');
const { newSessionKey } = await import('../chat-engine.js');
const { SESSION_HEADER } = await import('../request-session.js');
const { TYPE } = await import('../library-engine.js');
const { hashGreetingText } = await import('../greeting-ops.js');
const { convertedUser, writeLibraryCard, treeOf } = await import('../../tests/converted-user.fixture.js');

const user = await convertedUser('st-chats-openings-scale-test-');
const { directories } = user;
globalThis.DATA_ROOT = user.dataRoot;
writeAllSettings(directories, { username: 'Tester' });
const baseImage = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

/**
 * @param {string} avatar
 * @param {string[]} alternateGreetings
 */
async function writeCharacter(avatar, alternateGreetings) {
    const name = avatar.replace('.png', '');
    const data = {
        name, description: '', personality: '', scenario: '', first_mes: `${name} says hello`, mes_example: '', system_prompt: '',
        post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: alternateGreetings, extensions: {},
    };
    const cardJson = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', ...data, avatar, data });
    await writeLibraryCard(user, avatar, cardJson, writeCard(baseImage, cardJson));
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = { directories, profile: { handle: 'u' } };
    next();
});
app.use('/api/chats', router);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const address = /** @type {import('node:net').AddressInfo} */ (server.address());
const base = `http://127.0.0.1:${address.port}`;

afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

/**
 * @param {string} route
 * @param {string} tab
 * @param {object} body
 */
async function post(route, tab, body) {
    const res = await fetch(`${base}/api/chats/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: tab }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
}

/**
 * The store reads a run makes: how many chat queries, and which whole entities it reads
 * @param {() => Promise<unknown>} run
 */
async function reads(run) {
    const { lib } = user.store;
    const store = /** @type {any} */ (user.store.lib.store);
    const chatQuery = store.chatQuery;
    const entities = lib.entities;
    let queries = 0;
    /** @type {bigint[]} */
    const whole = [];
    store.chatQuery = (/** @type {any[]} */ ...args) => {
        queries++;
        return chatQuery.apply(store, args);
    };
    lib.entities = (/** @type {any[]} */ ids, /** @type {any} */ only) => {
        if (only === undefined) whole.push(...ids.filter(id => id !== null));
        return entities.call(lib, ids, only);
    };
    try {
        await run();
    } finally {
        store.chatQuery = chatQuery;
        lib.entities = entities;
    }
    return { queries, whole };
}

/**
 * A character of `n` greetings and its chat, imported with an opening for each greeting, each the greeting's text
 * @param {string} avatar
 * @param {number} n
 */
async function importedChat(avatar, n) {
    const texts = Array.from({ length: n }, (_, i) => `${avatar} greeting ${i}`);
    await writeCharacter(avatar, texts);
    const { greetings } = await user.store.lib.greetingModel(avatar);
    const tree = await treeOf(user.store, { avatar });
    const [character] = await user.store.lib.ids(TYPE.character, [avatar]);
    const speaker = (await user.store.people.speakers([character])).get(character) ?? null;
    const contents = greetings.map(g => ({ name: speaker?.name, is_user: false, is_system: false, mes: g.text, extra: { greeting_id: g.id } }));
    const { node_ids } = await user.store.chats.addFirstMessages({ tree, treeSpeaker: speaker, contents, actor: { user: 'u' } });
    return { greetings, tree, node_ids };
}

/**
 * Uses one greeting in the chat, then reads the siblings beside the opening it went to
 * @param {string} avatar
 * @param {{ id: number, text: string }} greeting
 * @param {string} tab
 */
async function useAndStep(avatar, greeting, tab) {
    const used = await reads(() => post('first-message/use-greeting', tab, { avatar_url: avatar, greeting_id: greeting.id, expected_hash: hashGreetingText(greeting.text) }));
    const opened = await post('first-message/use-greeting', tab, { avatar_url: avatar, greeting_id: greeting.id, expected_hash: hashGreetingText(greeting.text) });
    assert.equal(opened.status, 200);
    const opening = opened.body.opened.first_message;
    const near = await reads(() => post('near-siblings', tab, { avatar_url: avatar, of: [{ node_id: opening.node_id }] }));
    const beside = await post('near-siblings', tab, { avatar_url: avatar, of: [{ node_id: opening.node_id }] });
    return { used, near, opening, beside: beside.body.near[0] };
}

test('using a greeting and stepping beside it read no whole card, and as much on a card of 3000 greetings as on one of 30', async () => {
    const small = await importedChat('Few.png', 30);
    const large = await importedChat('Many.png', 3000);
    const tab = newSessionKey();
    await useAndStep('Few.png', small.greetings[16], tab);
    const many = await useAndStep('Many.png', large.greetings[1717], tab);
    const few = await useAndStep('Few.png', small.greetings[17], tab);

    assert.equal(many.opening.mes, large.greetings[1717].text);
    assert.deepEqual([many.opening.sibling_index, many.opening.sibling_count], [1717, 3001]);
    assert.deepEqual([many.beside.before[0].mes, many.beside.after[0].mes], [large.greetings[1716].text, large.greetings[1718].text]);
    assert.deepEqual([few.opening.sibling_index, few.opening.sibling_count], [17, 31]);

    const [card] = await user.store.lib.ids(TYPE.character, ['Many.png']);
    assert.deepEqual(many.used.whole.filter(id => id === card), [], 'use in chat reads no whole card');
    assert.deepEqual(many.near.whole.filter(id => id === card), [], 'the siblings beside read no whole card');
    assert.equal(many.used.queries, few.used.queries, 'use in chat asks the store as much at 3000 greetings as at 30');
    assert.equal(many.near.queries, few.near.queries, 'the siblings beside ask the store as much at 3000 greetings as at 30');
});
