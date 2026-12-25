import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { hashGreetingText } from './greeting-ops.js';
import { HASH } from './library-codes.js';
import { calculateDataSize } from './character-shallow.js';
import { says, userSays } from './chat-test-library.js';

const actor = { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000b1' };
const card = (first = 'Hello', alternateGreetings = []) => JSON.stringify({ name: 'Cara', spec: 'chara_card_v2', spec_version: '2.0', data: {
    name: 'Cara', description: '', personality: '', scenario: '', first_mes: first, mes_example: '', alternate_greetings: alternateGreetings,
    creator_notes: '', system_prompt: '', post_history_instructions: '', tags: [], creator: '', character_version: '', extensions: {},
} });
async function fixture() {
    const { emptyUser } = await import('../tests/converted-user.fixture.js');
    const user = await emptyUser('greeting-edit-');
    const { id: cara } = await user.store.lib.writeCard({ avatar: 'Cara.png' }, card('Hello', ['Other']));
    const { tree } = await user.store.chats.start({ people: [{ character: cara }], actor });
    return { ...user, cara, tree };
}

test('edits one field without rewriting the whole card', async () => {
    const user = await fixture();
    try {
        const { lib } = user.store;
        const model = await lib.greetingModel(user.cara);
        const target = model.greetings[1];
        const originalIdentity = (await lib.character(user.cara)).hashes.find(h => h.which === HASH.identity).hash.toString('hex');
        const assembled = lib.assembled;
        const { writeCard, cards } = lib;
        const greetingModel = lib.greetingModel;
        lib.greetingModel = () => { throw Error('whole greeting list on edit'); };
        lib.assembled = lib.writeCard = lib.cards = () => { throw Error('whole card on edit'); };
        const result = await lib.editGreeting(user.cara, target.id, hashGreetingText('Other'), 'Changed 🐈');
        assert.equal(result.ok, true);
        assert.notEqual(result.baseRevision, result.revision);
        assert.equal('greetings' in result, false);
        const retry = await lib.editGreeting(user.cara, target.id, hashGreetingText('Other'), 'Changed 🐈');
        assert.equal(retry.ok, true);
        assert.equal(retry.changed, false);
        assert.equal((await lib.editGreeting(user.cara, target.id, hashGreetingText('Other'), 'No')).status, 409);
        assert.equal((await lib.editGreeting(user.cara, target.id, hashGreetingText('Changed 🐈'), 'Hello')).sameId, model.defaultId);
        lib.assembled = assembled; lib.writeCard = writeCard; lib.cards = cards; lib.greetingModel = greetingModel;
        const e = await lib.character(user.cara);
        const saved = await lib.assembled(e);
        assert.equal(saved.data.alternate_greetings[0], 'Changed 🐈');
        assert.equal(e.dataSize, calculateDataSize(saved.data));
        assert.equal(e.hashes.some(h => h.which === HASH.identity), false);
        assert.deepEqual(await lib.store.chatQuery('dirtyCardIdentities', {}), [user.cara]);
        const { computeContentIdentityHash } = await import('./card-identity-hash.js');
        assert.equal(await lib.findByHash(HASH.identity, originalIdentity), null);
        assert.equal(await lib.findByHash(HASH.identity, computeContentIdentityHash(saved)), user.cara);
        assert.deepEqual(await lib.store.chatQuery('dirtyCardIdentities', {}), []);
    } finally { await user.close(); }
});

test('keeps the greeting text index current across changes and reopen', async () => {
    const user = await fixture();
    try {
        const { chats, lib } = user.store;
        const sent = await chats.appendMessages({ tree: user.tree, after: null, actor, contents: [says(user.cara, 'Cara', 'Hello'), says(user.cara, 'Cara', 'Hello')] });
        const [root, reply] = await chats.messageIds(sent.node_ids);
        let activeStore = user.store;
        const matching = text => activeStore.lib.store.chatQuery('firstMessagesMatchingText', { card: user.cara, text });
        assert.deepEqual((await matching('Hello')).map(r => r.id), [root]);
        await chats.editMessages({ tree: user.tree, actor, edits: [{ node_id: sent.node_ids[0], patch: { mes: 'New' }, finished: true }] });
        assert.equal((await matching('Hello')).length, 0);
        assert.deepEqual((await matching('New')).map(r => r.id), [root]);
        await lib.store.commit([{ kind: 'messageParent', message: reply }]);
        assert.deepEqual((await matching('Hello')).map(r => r.id), [reply]);
        await lib.store.commit([{ kind: 'messageParent', message: reply, parent: root }]);
        assert.equal((await matching('Hello')).length, 0);
        await lib.store.commit([{ kind: 'jsonValue', message: root, field: 18, json: '999' }]);
        assert.equal((await matching('New')).length, 0);
        await lib.store.commit([{ kind: 'valueDelete', message: root, field: 18 }]);
        assert.equal((await matching('New')).length, 1);
        const stores = await import('./user-stores.js');
        await stores.closeUserStores();
        activeStore = await stores.userStore(user.directories, 'u');
        assert.deepEqual((await matching('New')).map(row => row.id), [root]);
        await activeStore.lib.store.commit([{ kind: 'messageDelete', message: reply, time: Date.now() }, { kind: 'messageDelete', message: root, time: Date.now() }]);
        assert.equal((await matching('New')).length, 0);
    } finally { await user.close(); }
});

test('keeps a name-macro edit compact among 1000 greetings', async () => {
    const user = await fixture();
    try {
        const { lib } = user.store;
        await lib.writeCard(user.cara, card('Hello', Array.from({ length: 999 }, (_, i) => `Greeting ${i}`)));
        const target = (await lib.greetingModel(user.cara)).greetings.find(g => g.text === 'Greeting 499');
        const { changeGreetings } = await import('./endpoints/characters.js');
        const read = lib.store.chatQuery.bind(lib.store);
        const queriedOps = [];
        lib.store.chatQuery = (op, args) => { queriedOps.push(op); assert.notEqual(op, 'conversations'); return read(op, args); };
        let wholeReads = 0;
        lib.greetingModel = lib.assembled = lib.writeCard = () => { wholeReads++; throw Error('whole greeting/card read'); };
        const start = performance.now();
        const result = await changeGreetings({ directories: user.directories, store: user.store, character: user.cara, change: {
            op: 'edit', id: target.id, hash: hashGreetingText('Greeting 499'), text: 'Changed {{char}} and {{user}}',
        } });
        assert.equal(result.ok, true);
        assert.equal(wholeReads, 0);
        assert.equal(JSON.stringify(result, (_, v) => typeof v === 'bigint' ? String(v) : v).length < 500, true);
        assert.deepEqual(queriedOps.filter(op => op === 'greetingsMatchingText' || op === 'firstMessagesMatchingText'), ['greetingsMatchingText', 'firstMessagesMatchingText']);
        process.stderr.write(`1000-greeting edit: ${(performance.now() - start).toFixed(2)} ms\n`);
    } finally { await user.close(); }
});

test('restores an existing greeting origin without rewriting the greeting', async () => {
    const user = await fixture();
    try {
        const { chats, lib } = user.store;
        const sent = await chats.appendMessages({ tree: user.tree, after: null, actor, contents: [says(user.cara, 'Cara', 'Hello'), userSays('nobody', 'You', 'Reply')] });
        await chats.editMessages({ tree: user.tree, actor, edits: [{ node_id: sent.node_ids[0], patch: { mes: 'Wanted' }, finished: true }] });
        const writes = [];
        const collect = records => writes.push(...records);
        user.store.events.on('commit', collect);
        const { changeGreetings } = await import('./endpoints/characters.js');
        const result = await changeGreetings({ directories: user.directories, store: user.store, character: user.cara, change: { op: 'edit', id: 0, hash: hashGreetingText('Hello'), text: 'Wanted' } });
        user.store.events.off('commit', collect);
        assert.equal(result.ok, true);
        assert.equal(writes.some(record => record.message !== undefined), false);
        assert.equal((await chats.firstMessageSwipes({ tree: user.tree, actor })).total, 2);
        assert.equal((await lib.readGreeting(user.cara, 0)).text, 'Wanted');
    } finally { await user.close(); }
});
