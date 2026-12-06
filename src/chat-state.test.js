import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');
const { baselineAfter, baselineOf, metadataChanges, replaceInPlace } = await import('../public/scripts/state-sync.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-state-test-'));
const stores = [];
afterAll(async () => {
    for (const store of stores) await store.close();
    fs.rmSync(root, { recursive: true, force: true });
});

const cara = { id: 1n, name: 'Cara', avatar: 'cara.png' };
const people = {
    speakers: async ids => new Map(ids.filter(id => id === cara.id).map(id => [id, cara])),
    byAvatar: async avatars => new Map(avatars.filter(a => a === cara.avatar).map(a => [a, cara])),
};
people.owners = fakeOwners(people);
const tabA = { user: 'ann', session: '0190a1b2-0000-7000-8000-0000000000a1' };
const tabB = { user: 'bea', session: '0190a1b2-0000-7000-8000-0000000000b2' };
const greeting = { name: 'Cara', is_user: false, is_system: false, send_date: '2025-10-10T10:00:00.000Z', mes: 'Hello!', extra: {} };

let n = 0;
async function open(engine) {
    const store = await engine.Store.open(path.join(root, `engine-${n++}`));
    stores.push(store);
    const chats = await ChatEngine.open(store, people);
    let clock = 1_760_090_000_000;
    chats.now = () => (clock += 1000);
    const t = 5n;
    const { node_ids: [at] } = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [greeting], actor: tabA });
    const state = async () => (await chats.stateAt({ tree: t, at })).state;
    return { chats, t, at, state };
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: keeps both tabs' changes to different keys`, async () => {
        const { chats, t, at, state } = await open(engine);
        await chats.mergeMetadata({ tree: t, at, set: { hp: 3 }, unset: [], actor: tabA });
        await chats.mergeMetadata({ tree: t, at, set: { mp: 1 }, unset: [], actor: tabB });
        assert.deepEqual(await state(), { hp: 3, mp: 1 });
        await chats.mergeMetadata({ tree: t, at, set: { gold: 5 }, unset: ['hp'], actor: tabB });
        assert.deepEqual(await state(), { mp: 1, gold: 5 });
        const head = await chats.store.chatQuery('nextIds', {});
        await chats.mergeMetadata({ tree: t, at, set: { mp: 1, gold: 5 }, unset: ['nobody'], actor: tabA });
        assert.deepEqual(await chats.store.chatQuery('nextIds', {}), head);
    });

    test(`${kind}: reads no stored chat variables`, async () => {
        const { chats, t, at, state } = await open(engine);
        const [message] = await chats.messageIds([at]);
        const VARIABLE = 8;
        const PRODUCED = 16;
        await chats.store.commit([
            { kind: 'stateChange', id: chats.next.change++, tree: t, time: 1, author: VARIABLE, key: 'hp', value: '3' },
            { kind: 'stateChange', id: chats.next.change++, message, time: 1, author: VARIABLE | PRODUCED, key: 'gold', value: '1' },
            { kind: 'stateChange', id: chats.next.change++, tree: t, time: 1, author: 0, key: 'note', value: '"x"' },
        ]);
        assert.deepEqual(await state(), { note: 'x' });
        assert.deepEqual(await chats.store.chatQuery('produced', { messages: [message] }), [[]]);
    });

    test(`${kind}: keeps a reply's state changes on regeneration`, async () => {
        const { chats, t, at } = await open(engine);
        const reply = { name: 'Cara', is_user: false, mes: 'You find a coin.', extra: {} };
        const gain = [{ key: 'gold', value: 1 }, { key: 'scene', value: 'road' }];
        const append = (changes, actor = tabA, sendKeys = []) => chats.appendMessages({ tree: t, treeSpeaker: cara, after: at, contents: [reply], changes: [changes], sendKeys, actor });
        const stateAt = async id => (await chats.stateAt({ tree: t, at: id })).state;
        await chats.mergeMetadata({ tree: t, at, set: { scene: 'road' }, unset: [], actor: tabA });

        const first = await append(gain, tabA, ['k1']);
        const [r1] = first.node_ids;
        assert.deepEqual(await stateAt(r1), { scene: 'road', gold: 1 });
        assert.deepEqual(await stateAt(at), { scene: 'road' });

        await chats.mergeMetadata({ tree: t, at: r1, set: { mood: 'glad' }, unset: [], actor: tabA });
        const head = await chats.store.chatQuery('nextIds', {});
        assert.deepEqual((await append(gain, tabB)).node_ids, [r1]);
        assert.equal((await chats.store.chatQuery('nextIds', {})).change, head.change);
        assert.equal((await chats.store.chatQuery('nextIds', {})).message, head.message);

        const [r2] = (await append([{ key: 'gold', value: 2 }])).node_ids;
        const [r3] = (await append([])).node_ids;
        assert.equal(new Set([r1, r2, r3]).size, 3);
        assert.deepEqual(await stateAt(r2), { scene: 'road', gold: 2 });
        assert.deepEqual(await stateAt(r3), { scene: 'road' });
        assert.deepEqual((await append([])).node_ids, [r3]);
        assert.deepEqual((await append([{ key: 'gold', value: 2 }])).node_ids, [r2]);

        const head2 = await chats.store.chatQuery('nextIds', {});
        const again = await append([{ key: 'gold', value: 9 }], tabA, ['k1']);
        assert.deepEqual(again.already_stored, [r1]);
        assert.deepEqual(await chats.store.chatQuery('nextIds', {}), head2);
        const user = { name: 'You', is_user: true, mes: 'I take it.', extra: {} };
        const chain = await chats.appendMessages({
            tree: t, treeSpeaker: cara, after: at, contents: [reply, user],
            changes: [gain, [{ key: 'gold', value: 1 }, { key: 'took', value: true }]], actor: tabA,
        });
        assert.equal(chain.node_ids[0], r1);
        assert.deepEqual(await stateAt(chain.node_ids[1]), { scene: 'road', gold: 1, mood: 'glad', took: true });
        assert.deepEqual(await chats.store.chatQuery('produced', { messages: [(await chats.messageIds([chain.node_ids[1]]))[0]] }),
            [[{ key: 'took', value: 'true' }]]);
    });

    test(`${kind}: matches a message by its text, author, tool calls and state changes`, async () => {
        const { chats, t, at } = await open(engine);
        const reply = { name: 'Cara', is_user: false, mes: 'You find a coin.', extra: {} };
        const append = (/** @type {any[]} */ contents, /** @type {any[]} */ changes) => chats.appendMessages({ tree: t, treeSpeaker: cara, after: at, contents, changes, actor: tabA });
        const gold = (/** @type {number} */ value) => [[{ key: 'gold', value }]];
        const [r1] = (await append([reply], gold(1))).node_ids;
        const head = await chats.store.chatQuery('nextIds', {});
        assert.deepEqual((await append([reply], gold(1))).node_ids, [r1], 'the same text, author and state changes are the same message');
        assert.deepEqual(await chats.store.chatQuery('nextIds', {}), head);
        const [r2] = (await append([reply], gold(2))).node_ids;
        assert.notEqual(r2, r1, 'other state changes are another message');

        const call = (/** @type {string} */ id) => ({ name: 'System', is_user: false, is_system: true, mes: 'Tool calls: roll', extra: { tool_invocations: [{ id, name: 'roll', parameters: '{}', result: null }] } });
        const [c1] = (await append([call('c1')], [])).node_ids;
        assert.deepEqual((await append([call('c1')], [])).node_ids, [c1], 'the same tool calls are the same message');
        const [c2] = (await append([call('c2')], [])).node_ids;
        assert.notEqual(c2, c1, 'other tool calls with the same text are another message');
        const resolved = { ...call('c2'), extra: { tool_invocations: [{ ...call('c2').extra.tool_invocations[0], result: '4' }] } };
        assert.deepEqual(await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: c2, content: resolved }], actor: tabA }), { ok: true, applied: 1, rejected: [], sameTextSwipes: [] });

        const [r3] = (await append([{ ...reply, mes: 'Nothing here.' }], [])).node_ids;
        assert.equal((await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: r3, content: reply }], actor: tabA })).applied, 1, 'a reply with state changes is not the same as one without');
        const [r4] = (await append([{ ...reply, mes: 'Nothing.' }], gold(2))).node_ids;
        const same = await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: r4, content: reply }], actor: tabA });
        assert.deepEqual(same.rejected.map((/** @type {any} */ r) => r.same), [{ node_id: r2 }], 'an edit to the text of one with its state changes is to that message');
    });

    test(`${kind}: attaches a continue's state changes to the continued reply`, async () => {
        const { chats, t, at } = await open(engine);
        const reply = { name: 'Cara', is_user: false, mes: 'You find', extra: {} };
        const [r] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: at, contents: [reply], changes: [[{ key: 'gold', value: 1 }]], actor: tabA })).node_ids;
        const [id] = await chats.messageIds([r]);
        const continued = { ...reply, mes: 'You find a coin.' };
        const edited = await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: r, content: continued, changes: [{ key: 'gold', value: 2 }, { key: 'scene', value: 'road' }] }], actor: tabA });
        assert.deepEqual(edited, { ok: true, applied: 1, rejected: [], sameTextSwipes: [] });
        assert.deepEqual((await chats.stateAt({ tree: t, at: r })).state, { gold: 2, scene: 'road' });
        assert.deepEqual(await chats.store.chatQuery('produced', { messages: [id] }),
            [[{ key: 'gold', value: '1' }, { key: 'gold', value: '2' }, { key: 'scene', value: '"road"' }]]);
        const head = await chats.store.chatQuery('nextIds', {});
        const rejected = await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: r, content: { ...reply, mes: '' }, changes: [{ key: 'gold', value: 3 }] }], actor: tabA });
        assert.equal(rejected.rejected.length, 1);
        assert.equal((await chats.store.chatQuery('nextIds', {})).change, head.change);
    });

    test(`${kind}: merges two pages' changes to different keys`, async () => {
        const { chats, t, at, state } = await open(engine);
        const page = async () => {
            const metadata = {};
            replaceInPlace(metadata, await state());
            return { metadata, baseline: baselineOf(metadata) };
        };
        const save = async (p, actor) => {
            const changes = metadataChanges(p.metadata, p.baseline);
            if (!changes) return;
            await chats.mergeMetadata({ tree: t, at, set: changes.set, unset: changes.unset, actor });
            p.baseline = baselineAfter(p.baseline, changes);
        };
        await chats.mergeMetadata({ tree: t, at, set: { note: 'n', hp: 3, mp: 1 }, unset: [], actor: tabA });
        const a = await page();
        const b = await page();
        a.metadata.hp = 4;
        delete a.metadata.mp;
        b.metadata.gold = 7;
        b.metadata.note = 'm';
        await save(a, tabA);
        await save(b, tabB);
        assert.deepEqual(await state(), { note: 'm', hp: 4, gold: 7 });
        const head = await chats.store.chatQuery('nextIds', {});
        await save(a, tabA);
        await save(b, tabB);
        assert.deepEqual(await chats.store.chatQuery('nextIds', {}), head);
    });
}
