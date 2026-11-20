import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { loadEngine } from '../engine/load.js';
import { oldStoreOracle } from '../tests/util/old-store-oracle.js';
import { fakeOwners } from './chat-test-people.js';

const oracles = [await oldStoreOracle('chat-engine/message-tree', 'message-tree-db.js', () => directories, { files: false })];
const tree = oracles[0].store;
const { AUTHOR, ChatEngine, MODE, defaultSessionKey, newSessionKey } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-engine-test-'));
const directories = { root };

function testAgainstOld(/** @type {string} */ name, /** @type {() => Promise<void>} */ fn) {
    test(name, async () => {
        for (const o of oracles) o.begin(name);
        await fn();
        for (const o of oracles) o.end();
    });
}
after(() => {
    tree.disposeMessageTreeStores();
    fs.rmSync(root, { recursive: true, force: true });
});

const cara = { id: 1n, name: 'Cara', avatar: 'cara.png' };
const people = {
    speakers: async ids => new Map(ids.filter(id => id === cara.id).map(id => [id, cara])),
    byAvatar: async avatars => new Map(avatars.filter(a => a === cara.avatar).map(a => [a, cara])),
};
people.owners = fakeOwners(people);
const actor = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000aa' };
const ivy = { id: 2n, name: 'Ivy', avatar: 'ivy.png' };
const ivyPeople = {
    speakers: async ids => new Map(ids.filter(id => id === ivy.id).map(id => [id, ivy])),
    byAvatar: async avatars => new Map(avatars.filter(a => a === ivy.avatar).map(a => [a, ivy])),
};
ivyPeople.owners = fakeOwners(ivyPeople);

const greeting = { name: 'Cara', is_user: false, is_system: false, send_date: '2025-10-10T10:00:00.000Z', mes: 'Hello!', extra: {} };
const user1 = { name: 'You', is_user: true, is_system: false, send_date: '2025-10-10T10:01:00.000Z', mes: 'Hi Cara.', extra: { isSmallSys: false } };
const bot1 = { name: 'Cara', is_user: false, mes: 'How are you?', extra: { api: 'openai', model: 'm' }, send_date: '2025-10-10T10:02:00.000Z' };
const bot1b = { name: 'Cara', is_user: false, mes: 'What brings you here?', extra: {}, send_date: '2025-10-10T10:03:00.000Z' };
const user2 = { name: 'You', is_user: true, is_system: false, send_date: '2025-10-10T10:04:00.000Z', mes: 'Just visiting.', extra: {} };
const inserted = { name: 'You', is_user: true, is_system: false, send_date: '2025-10-10T10:05:00.000Z', mes: '(an aside)', extra: {} };

function normalized(messages, names) {
    return messages.map(m => {
        const out = structuredClone(m);
        out.node_id = names.get(m.node_id) ?? m.node_id;
        for (const i of Array.isArray(out.swipe_info) ? out.swipe_info : []) i.node_id = names.get(i.node_id) ?? i.node_id;
        return out;
    });
}

/**
 * The messages as the old store holds them, which records no `extra.generated`: each message or alternative the given
 * ones name records the given spans
 * @param {any[]} messages
 * @param {Map<string, [number, number][]>} recorded by name
 * @param {string} label
 */
function asOldStore(messages, recorded, label) {
    const strip = (/** @type {any} */ m) => {
        if (!recorded.has(m.node_id)) return m;
        assert.deepEqual(m.extra.generated, recorded.get(m.node_id), label);
        const extra = { ...m.extra };
        delete extra.generated;
        return { ...m, extra };
    };
    return messages.map(m => ({ ...strip(m), ...(Array.isArray(m.swipe_info) ? { swipe_info: m.swipe_info.map(strip) } : {}) }));
}

function withBranchesOfLabels(messages) {
    return messages.map(m => {
        const out = structuredClone(m);
        if (out.extra && typeof out.extra === 'object') {
            delete out.extra.branches;
            if (typeof out.extra.bookmark_link === 'string') {
                const { bookmark_link: link, ...rest } = out.extra;
                const flagged = Object.hasOwn(rest, tree.ITEMIZED_PROMPT_FLAG);
                delete rest[tree.ITEMIZED_PROMPT_FLAG];
                out.extra = { ...rest, bookmark_link: link, branches: [link], ...(flagged ? { [tree.ITEMIZED_PROMPT_FLAG]: true } : {}) };
            }
        }
        return out;
    });
}


for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    testAgainstOld(`${kind}: a conversation built both ways loads the same`, async () => {
        const owner = `cara-${kind}`;
        const store = await engine.Store.open(path.join(root, `engine-${kind}`));
        const chats = await ChatEngine.open(store, people);
        let clock = 1_760_090_000_000;
        chats.now = () => (clock += 1000);
        const oldNames = new Map();
        const newNames = new Map();
        const name = (oldId, newId, n) => {
            oldNames.set(oldId, n);
            newNames.set(newId, n);
        };
        const t = cara.id;

        const [og] = (await tree.addOpeningAlternatives(directories, owner, [greeting])).node_ids;
        const ng = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [greeting], actor: { user: actor.user } })).node_ids[0];
        name(og, ng, 'greeting');
        await chats.select({ tree: t, node_id: ng, actor });
        const old1 = await tree.appendMessages(directories, owner, og, [user1, bot1], { sendKeys: ['k1', null] });
        const new1 = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: ng, contents: [user1, bot1], sendKeys: ['k1', null], actor });
        name(old1.node_ids[0], new1.node_ids[0], 'user1');
        name(old1.node_ids[1], new1.node_ids[1], 'bot1');
        const retryOld = await tree.appendMessages(directories, owner, og, [user1], { sendKeys: ['k1'] });
        const retryNew = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: ng, contents: [user1], sendKeys: ['k1'], actor });
        assert.deepEqual(retryNew.already_stored, [new1.node_ids[0]]);
        assert.deepEqual(retryOld.already_stored, [old1.node_ids[0]]);
        const twinNew = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: new1.node_ids[0], contents: [bot1], actor });
        assert.deepEqual(twinNew.node_ids, [new1.node_ids[1]]);

        const [ob] = (await tree.addAlternatives(directories, owner, old1.node_ids[1], [bot1b])).node_ids;
        const nb = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: new1.node_ids[0], contents: [bot1b], actor: { user: actor.user } })).node_ids[0];
        name(ob, nb, 'bot1b');
        await tree.selectDefaultChild(directories, ob);
        await chats.select({ tree: t, node_id: nb, actor });
        const old2 = await tree.appendMessages(directories, owner, ob, [user2]);
        const new2 = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: nb, contents: [user2], actor });
        name(old2.node_ids[0], new2.node_ids[0], 'user2');

        const compare = async (label, recorded = new Map()) => {
            const o = await tree.loadAtNode(directories, owner, og);
            const { at } = await chats.pointer(actor.session);
            const n = await chats.load({ tree: t, at });
            assert.deepEqual(asOldStore(normalized(n.messages, newNames), recorded, label), normalized(withBranchesOfLabels(o.messages), oldNames), label);
        };
        await compare('after sends, a retry, an alternative and a choice');

        const edited = { ...bot1b, mes: 'What brings you here, traveler?', extra: { api: 'x' } };
        await tree.editMessage(directories, owner, ob, edited);
        assert.deepEqual((await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: nb, content: edited }], actor })).refused, []);
        const edit = new Map([['bot1b', []]]);
        await compare('after an edit, which makes the text the person\'s', edit);
        const refused = await chats.editMessages({ tree: t, treeSpeaker: cara, edits: [{ node_id: nb, content: { ...edited, mes: '' } }, { node_id: nb, content: bot1 }], actor });
        assert.deepEqual(refused.refused.map(r => r.reason), ['refused to blank stored text', 'an alternative with this text already exists']);

        const oldStats = (await tree.readMessageStats(directories, [owner])).owners.get(owner);
        const { owners: [newStats] } = await store.chatRead('stats', { owners: [t] });
        assert.deepEqual(
            { user: newStats.userMsgs, char: newStats.charMsgs, userWords: newStats.userWords, charWords: newStats.charWords, swipes: newStats.swipes },
            { user: oldStats.user_msgs, char: oldStats.char_msgs, userWords: oldStats.user_words, charWords: oldStats.char_words, swipes: oldStats.swipes },
        );
        const og2 = await tree.graftMessage(directories, owner, ob, old2.node_ids[0], inserted);
        const ng2 = await chats.graftMessage({ tree: t, treeSpeaker: cara, after: nb, before: new2.node_ids[0], content: inserted, actor });
        name(og2.node_id, ng2.node_id, 'inserted');
        await compare('after a graft', edit);
        assert.equal((await chats.cutFromPath({ tree: t, first: ng2.node_id, last: ng2.node_id, actor, confirm: 'any' })).ok, true);
        await tree.degraftMessage(directories, owner, og2.node_id);
        assert.equal((await tree.deleteAlternative(directories, owner, og2.node_id)).ok, true);
        await compare('after a cut', edit);
        await tree.labelNode(directories, old1.node_ids[0], 'Saved here', { ownerId: owner });
        await chats.createBookmark({ tree: t, node_id: new1.node_ids[0], name: 'Saved here', actor });
        await compare('after a bookmark on the path', edit);

        await tree.labelNode(directories, old1.node_ids[1], 'Checkpoint', { ownerId: owner });
        const checkpoint = await chats.createBookmark({ tree: t, node_id: new1.node_ids[1], name: 'Checkpoint', mode: MODE.pinned, actor });
        const atFirst = await chats.load({ tree: t, at: new1.node_ids[1] });
        const reply = atFirst.messages.find(m => m.node_id === new1.node_ids[1]);
        assert.equal(reply.extra.bookmark_link, checkpoint.name);
        assert.deepEqual(reply.extra.branches, [checkpoint.name]);
        const oldAtFirst = await tree.loadAtNode(directories, owner, old1.node_ids[1]);
        const withoutLast = ms => ms.map((m, i) => {
            if (i === ms.length - 1) {
                delete m.extra?.bookmark_link;
                delete m.extra?.branches;
            }
            return m;
        });
        assert.deepEqual(withoutLast(asOldStore(normalized(atFirst.messages, newNames), edit, 'at the first reply')), withoutLast(normalized(withBranchesOfLabels(oldAtFirst.messages), oldNames)));

        await chats.mergeMetadata({ tree: t, at: new1.node_ids[1], set: { note_prompt: 'A', variables: { hp: 3 } }, unset: [], actor });
        await chats.mergeMetadata({ tree: t, at: nb, set: { note_prompt: 'B', variables: { hp: 2, mp: 1 } }, unset: [], actor });
        assert.deepEqual(await chats.metadata(t, (await chats.messageIds([nb]))[0]), { note_prompt: 'B', variables: { hp: 2, mp: 1 } });
        assert.deepEqual(await chats.metadata(t, (await chats.messageIds([new1.node_ids[1]]))[0]), { note_prompt: 'A', variables: { hp: 3 } });
        await chats.mergeMetadata({ tree: t, at: nb, set: {}, unset: ['note_prompt', 'variables'], actor });
        assert.deepEqual(await chats.metadata(t, (await chats.messageIds([nb]))[0]), {});
        await chats.mergeMetadata({ tree: t, at: nb, set: { variables: {} }, unset: [], actor });
        assert.deepEqual(await chats.metadata(t, (await chats.messageIds([nb]))[0]), { variables: {} });

        await chats.mergeMetadata({ tree: t, at: ng, set: { scene: 'inn' }, unset: [], variables: { set: { hp: 10 } }, actor });
        const head = await store.chatRead('nextIds', {});
        await chats.mergeMetadata({ tree: t, at: new1.node_ids[0], set: { scene: 'inn', integrity: 'x' }, unset: [], actor, author: AUTHOR.script });
        assert.deepEqual(await store.chatRead('nextIds', {}), head, 'a key left as it is, and a derived key, record nothing');
        await chats.mergeMetadata({ tree: t, at: new1.node_ids[0], set: {}, unset: [], variables: { set: { hp: 9 } }, actor, author: AUTHOR.script });
        const read = await chats.stateAt({ tree: t, at: new1.node_ids[0] });
        assert.deepEqual(read.state, { variables: { hp: 9 }, scene: 'inn' });
        assert.deepEqual(await chats.stateAt({ tree: t, at: new1.node_ids[0], ifHash: read.hash }), { unchanged: true });
        assert.deepEqual((await chats.stateAt({ tree: t, at: ng })).state, { variables: { hp: 10 }, scene: 'inn' });
        assert.deepEqual(await chats.mergeMetadata({ tree: t, at: 'no such message', set: {}, unset: [], actor }), { ok: false, reason: 'unknown chat' });
        await chats.mergeMetadata({ tree: t, at: ng, set: {}, unset: ['scene'], variables: { unset: ['hp'] }, actor });
        await chats.mergeMetadata({ tree: t, at: new1.node_ids[0], set: {}, unset: [], variables: { unset: ['hp'] }, actor });

        assert.equal((await chats.load({ tree: t, at: nb, session: actor.session })).metadata.integrity, actor.session);
        const history = async () => store.chatRead('history', { session: (await store.chatRead('ids', { space: 1, keys: [actor.session] }))[0], limit: 1000 });
        await chats.mergeMetadata({ tree: t, at: nb, set: { integrity: 'other', main_chat: 'x' }, unset: ['integrity'], actor });
        assert.deepEqual(await chats.metadata(t, (await chats.messageIds([nb]))[0]), { variables: {} });

        const [inTree] = (await chats.sessionsInTree({ tree: t, limit: 10 })).rows;
        const where = (await chats.pointer(actor.session)).at;
        const shownPath = (await chats.load({ tree: t, at: where })).messages;
        assert.deepEqual(
            { session: inTree.session, name: inTree.name, at: inTree.at, count: inTree.message_count, last: inTree.last_mes },
            { session: actor.session, name: null, at: where, count: shownPath.length, last: shownPath[shownPath.length - 1].mes },
        );
        assert.deepEqual((await chats.recentSessions({ limit: 10 })).rows.map(r => r.session), [actor.session]);
        await chats.nameSession({ session: actor.session, name: 'Evening', actor });
        const named = (await chats.sessionsInTree({ tree: t, limit: 10, withMetadata: true })).rows[0];
        assert.equal(named.name, 'Evening');
        assert.equal(named.chat_metadata.integrity, actor.session);
        const before = (await history()).length;
        await chats.nameSession({ session: actor.session, name: 'Evening', actor });
        await chats.nameSession({ session: actor.session, name: null, actor });
        assert.equal((await chats.recentSessions({ limit: 10 })).rows[0].name, null);
        assert.equal((await history()).length, before);
        const second = { user: actor.user, session: '0190a1b2-0000-7000-8000-0000000000dd' };
        await chats.select({ tree: t, node_id: ng, actor: second });
        const both = await chats.sessionsInTree({ tree: t, limit: 1 });
        assert.deepEqual([both.rows[0].session, both.more], [second.session, true]);
        assert.deepEqual((await chats.sessionsInTree({ tree: t, limit: 1, before: both.rows[0].position })).rows.map(r => r.session), [actor.session]);
        assert.deepEqual(await chats.deleteSession(second.session), { ok: true });
        assert.deepEqual((await chats.recentSessions({ limit: 10 })).rows.map(r => r.session), [actor.session]);
        assert.deepEqual(await chats.deleteSession(second.session), { ok: false, reason: 'unknown session' });

        const marks = (await chats.bookmarks({ tree: t, limit: 10 })).rows;
        assert.deepEqual(marks.map(b => [b.name, b.mode, b.at]), [['Saved here', 'following', new1.node_ids[0]], ['Checkpoint', 'pinned', new1.node_ids[1]]]);
        await chats.changeBookmark({ tree: t, bookmark: marks[1].id, change: { name: 'Renamed', mode: MODE.following } });
        assert.deepEqual((await chats.bookmarks({ tree: t, after: marks[0].id, limit: 10 })).rows.map(b => [b.name, b.mode]), [['Renamed', 'following']]);
        await tree.labelNode(directories, old1.node_ids[1], 'Renamed', { ownerId: owner });
        assert.deepEqual(await chats.changeBookmark({ tree: t, bookmark: marks[0].id, change: { delete: true } }), { ok: true });
        await tree.labelNode(directories, old1.node_ids[0], null, { ownerId: owner });
        assert.deepEqual((await chats.bookmarks({ tree: t, limit: 10 })).rows.map(b => b.name), ['Renamed']);
        assert.deepEqual(await chats.changeBookmark({ tree: t + 1n, bookmark: marks[1].id, change: { name: 'x' } }), { ok: false, reason: 'unknown bookmark' });

        await tree.endPathAt(directories, owner, old1.node_ids[0]);
        assert.deepEqual(await chats.goTo({ tree: t, node_id: new1.node_ids[0], actor }), { ok: true });
        await compare('after ending the path', edit);
        const ends = (await store.chatRead('history', { session: (await store.chatRead('ids', { space: 1, keys: [actor.session] }))[0], limit: 1000 })).length;
        assert.deepEqual(await chats.goTo({ tree: t, node_id: new1.node_ids[0], actor }), { ok: true });
        assert.equal((await store.chatRead('history', { session: (await store.chatRead('ids', { space: 1, keys: [actor.session] }))[0], limit: 1000 })).length, ends, 'nothing written when nothing moves');
        await tree.endPathAtAnchor(directories, owner);
        assert.deepEqual(await chats.goTo({ tree: t, node_id: null, actor }), { ok: true });
        assert.equal(await tree.loadDefaultChain(directories, owner), null);
        assert.deepEqual(await chats.pointer(actor.session), { tree: t, at: null });
        assert.deepEqual((await chats.load({ tree: t, at: null })).messages, []);
        assert.deepEqual(await chats.goTo({ tree: t, node_id: 'no such message', actor }), { ok: false, reason: 'unknown node' });

        const sid = (await store.chatRead('ids', { space: 1, keys: [actor.session] }))[0];
        const entries = await store.chatRead('history', { session: sid, limit: 1000 });
        const back1 = await chats.step({ back: true, actor });
        assert.deepEqual(back1, { ok: true, tree: t, at: new1.node_ids[0] });
        const back2 = await chats.step({ back: true, actor });
        assert.equal(back2.ok, true);
        assert.deepEqual(await chats.pointer(actor.session), { tree: t, at: back2.at });
        assert.deepEqual(await chats.step({ back: false, actor }), back1);
        assert.equal((await store.chatRead('history', { session: sid, limit: 1000 })).length, entries.length);
        await chats.goTo({ tree: t, node_id: ng, actor });
        assert.deepEqual(await chats.step({ back: false, actor }), { ok: false, reason: 'nothing forward' });
        assert.deepEqual(await chats.step({ back: true, actor: { user: actor.user, session: '0190a1b2-0000-7000-8000-0000000000cc' } }), { ok: false, reason: 'nothing back' });

        const handle = actor.user;
        assert.deepEqual(await chats.resolveSession({ tree: t, user: handle, header: actor.session }), { session: actor.session, identifier: actor.session });
        const fresh = '0190a1b2-0000-7000-8000-0000000000bb';
        assert.deepEqual(await chats.resolveSession({ tree: t, user: handle, header: fresh }), { session: fresh, identifier: fresh });
        const v5 = (await chats.resolveSession({ tree: t, user: handle, header: 'none' })).identifier;
        assert.equal((await chats.resolveSession({ tree: t, user: handle, header: 'none' })).session, null);
        assert.equal(v5, defaultSessionKey(handle, t));
        const made = newSessionKey();
        assert.match(made, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.notEqual(made, newSessionKey());
        const [sessionId] = await store.chatRead('ids', { space: 1, keys: [actor.session] });
        await store.commit([{ kind: 'positionDelete', id: sessionId }]);
        assert.deepEqual(await chats.resolveSession({ tree: t, user: handle, header: actor.session }), { session: null, identifier: v5, gone: true });

        await store.close();
    });

    testAgainstOld(`${kind}: openings and alternatives answer as the old store's`, async () => {
        const owner = `ivy-${kind}`;
        const store = await engine.Store.open(path.join(root, `engine-openings-${kind}`));
        const chats = await ChatEngine.open(store, ivyPeople);
        let clock = 1_760_090_000_000;
        chats.now = () => (clock += 1000);
        const t = ivy.id;
        const names = new Map();
        const nameAll = (oldIds, newIds, labels) => oldIds.forEach((o, i) => {
            if (o !== null) names.set(o, labels[i]);
            if (newIds[i] !== null) names.set(newIds[i], labels[i]);
        });
        const mapped = value => JSON.parse(JSON.stringify(value), (_, v) => (typeof v === 'string' ? names.get(v) ?? v : v));

        const g = n => ({ name: 'Ivy', is_user: false, is_system: false, send_date: `2025-10-10T10:0${n}:00.000Z`, mes: `Greeting ${n}`, extra: {} });
        const blank = { ...g(9), mes: '   ' };
        const old1 = await tree.addOpeningAlternatives(directories, owner, [g(1), g(2), blank]);
        const new1 = await chats.addOpenings({ tree: t, treeSpeaker: ivy, contents: [g(1), g(2), blank], actor: { user: actor.user } });
        nameAll(old1.node_ids, new1.node_ids, ['g1', 'g2', null]);
        assert.deepEqual(mapped(new1), mapped(old1));
        const old2 = await tree.addOpeningAlternatives(directories, owner, [g(2), g(3)]);
        const new2 = await chats.addOpenings({ tree: t, treeSpeaker: ivy, contents: [g(2), g(3)], actor: { user: actor.user } });
        nameAll(old2.node_ids, new2.node_ids, ['g2', 'g3']);
        assert.deepEqual(mapped(new2), mapped(old2));
        assert.equal(await chats.pointer(actor.session), null);
        const before = await store.chatRead('nextIds', {});
        await chats.addOpenings({ tree: t, treeSpeaker: ivy, contents: [g(1)], actor: { user: actor.user } });
        assert.deepEqual(await store.chatRead('nextIds', {}), before);

        await chats.select({ tree: t, node_id: new1.node_ids[1], actor });
        await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: null, contents: [g(5)], actor });

        const r = n => ({ name: 'Ivy', is_user: false, send_date: `2025-10-10T11:0${n}:00.000Z`, mes: `Reply ${n}`, extra: { n } });
        const [o0] = (await tree.appendMessages(directories, owner, old1.node_ids[1], [r(0)])).node_ids;
        await new Promise(resolve => setTimeout(resolve, 5));
        const oldReplies = await tree.addAlternatives(directories, owner, o0, [r(1), r(2)]);
        const [n0] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: new1.node_ids[1], contents: [r(0)], actor })).node_ids;
        const newReplies = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: new1.node_ids[1], contents: [r(1)], actor: { user: actor.user } })).node_ids
            .concat((await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: new1.node_ids[1], contents: [r(2)], actor: { user: actor.user } })).node_ids);
        names.set(o0, 'r0');
        names.set(n0, 'r0');
        nameAll(oldReplies.node_ids, newReplies, ['r1', 'r2']);
        for (const [range, at] of [[{}, 1], [{ offset: 1, limit: 1 }, 2], [{ limit: 0 }, 0]]) {
            const o = await tree.getAlternatives(directories, at === 0 ? o0 : oldReplies.node_ids[at - 1], range);
            const n = await chats.alternatives({ node_id: at === 0 ? n0 : newReplies[at - 1], ...range });
            assert.deepEqual(mapped(n), mapped(o), JSON.stringify(range));
        }
        assert.deepEqual((await chats.alternatives({ node_id: new1.node_ids[0] })).alternatives.map(a => a.mes), ['Greeting 1', 'Greeting 2', 'Greeting 3', 'Greeting 5']);
        assert.equal(await chats.alternatives({ node_id: 'no such message' }), null);

        await store.close();
    });
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: a tree's openings follow their card greetings, linked when written; it shows where the session landed, else its chosen greeting, else the default`, async () => {
        const store = await engine.Store.open(path.join(root, `engine-shown-opening-${kind}`));
        const chats = await ChatEngine.open(store, { ...ivyPeople, greetingModel: async () => ({ greetings: [{ id: 5, text: 'Greeting 1' }, { id: 7, text: 'Greeting 2' }, { id: 9, text: 'Greeting 3' }], defaultId: 7, defaultEpoch: 0 }) });
        const t = ivy.id;
        const g = n => ({ name: 'Ivy', is_user: false, is_system: false, send_date: `2025-10-10T10:0${n}:00.000Z`, mes: `Greeting ${n}`, extra: {} });
        const cardOf = (texts, ids, defaultId, defaultEpoch = 0) => ({ greetings: texts.map((mes, i) => ({ ...g(i), mes })), ids, cards: ids.map(() => t), avatars: ids.map(() => ivy.avatar), epochs: ids.map(() => defaultEpoch), defaultAt: defaultId === null ? null : ids.indexOf(defaultId) });
        const card = cardOf(['Greeting 1', 'Greeting 2', 'Greeting 3'], [5, 7, 9], 7);
        const shown = async (c = card, who = actor) => {
            const o = await chats.openingAlternatives({ tree: t, actor: who, card: c });
            return o.alternatives[o.default_index - o.offset]?.mes ?? null;
        };

        assert.deepEqual(await chats.openingAlternatives({ tree: t, actor, card: cardOf([], [], null) }), {
            has_saved_chats: false, total: 0, stored: 0, default_index: 0, offset: 0, alternatives: [],
        });
        assert.equal(await shown(), 'Greeting 2');
        assert.equal(await shown(cardOf(['Greeting 1', 'Greeting 2', 'Greeting 3'], [5, 7, 9], null)), 'Greeting 1');

        await chats.chooseCardGreeting({ tree: t, greeting: { card: t, id: 9 }, actor });
        const [session] = await store.chatRead('ids', { space: 1, keys: [actor.session] });
        assert.deepEqual(await chats.cardChoice(session, t), { card: t, id: 9, epoch: 0 });
        assert.equal(await shown(), 'Greeting 3');
        assert.equal(await shown(card, { user: actor.user }), 'Greeting 2');
        assert.equal(await shown(cardOf(['Greeting 3, edited', 'Greeting 1'], [9, 5], 5)), 'Greeting 3, edited');
        assert.equal(await shown(cardOf(['Greeting 1', 'Greeting 2'], [5, 7], 7)), 'Greeting 2');
        assert.equal(await shown(cardOf(['Greeting 1', 'Greeting 2', 'Greeting 3'], [5, 7, 9], 5, 1)), 'Greeting 1', 'a choice holds until the default changes');

        await chats.newChat({ tree: t, actor });
        assert.equal(await chats.cardChoice(session, t), null);
        assert.equal(await shown(), 'Greeting 2');

        const [said] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: null, contents: [{ name: 'You', is_user: true, is_system: false, send_date: '2025-10-10T10:09:00.000Z', mes: 'hello', extra: {} }], actor })).node_ids;
        const landed = await chats.openingAlternatives({ tree: t, actor, card });
        assert.deepEqual(landed.alternatives.map(a => a.mes), ['Greeting 1', 'Greeting 2', 'Greeting 3', 'hello']);
        assert.equal(landed.stored, 1);
        assert.equal(landed.alternatives[landed.default_index].node_id, said);
        assert.deepEqual(landed.alternatives.slice(0, 3).map(a => a.extra.greeting_id), [5, 7, 9]);

        const from = (/** @type {number} */ id, /** @type {string} */ mes) => ({ ...g(0), mes, extra: { greeting_id: id } });
        for (const content of [from(9, 'Greeting 3, edited in the chat'), from(5, 'Greeting 1'), from(7, 'Greeting 2, said again'), from(4, 'From a deleted greeting')]) {
            await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: null, contents: [content], actor: { user: actor.user } });
        }
        const grouped = await chats.openingAlternatives({ tree: t, actor: { user: actor.user }, range: { limit: 20 }, card });
        assert.deepEqual(grouped.alternatives.map(a => a.mes), [
            'Greeting 1', 'Greeting 2', 'Greeting 2, said again', 'Greeting 3', 'Greeting 3, edited in the chat', 'hello', 'From a deleted greeting',
        ]);
        assert.deepEqual(grouped.alternatives.map(a => a.node_id === null), [false, true, false, true, false, false, false]);
        const unstored = await chats.openingAlternatives({ tree: t, actor: { user: actor.user }, range: { unstored: true }, card });
        assert.deepEqual(unstored.alternatives.map(a => [a.index, a.mes]), [[1, 'Greeting 2'], [3, 'Greeting 3']]);
        const ones = grouped.alternatives.filter(a => a.mes === 'Greeting 1');
        assert.equal(ones.length, 1, 'a stored opening with the greeting\'s text is that greeting, once');
        assert.equal(typeof ones[0].extra.greeting_hash, 'number');
        assert.equal(grouped.alternatives.find(a => a.mes === 'Greeting 3, edited in the chat').extra.greeting_hash, undefined);

        await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: null, contents: [from(9, 'Greeting 3, edited again')], actor: { user: actor.user } });
        const edited = await chats.openingAlternatives({ tree: t, actor: { user: actor.user }, range: { limit: 20 }, card });
        const origin = edited.alternatives.find(a => a.mes === 'Greeting 3, edited in the chat').node_id;
        await chats.addOpenings({ tree: t, treeSpeaker: ivy, contents: [from(9, 'Greeting 3, a copy of the first edit')], place: { after: origin }, actor: { user: actor.user } });
        const kept = await chats.openingAlternatives({ tree: t, actor: { user: actor.user }, range: { limit: 20 }, card });
        assert.deepEqual(kept.alternatives.map(a => a.mes).slice(3, 7), [
            'Greeting 3', 'Greeting 3, edited again', 'Greeting 3, edited in the chat', 'Greeting 3, a copy of the first edit',
        ], 'an opening from a greeting goes right after the greeting, and a copy right after what it copies');
        for (let offset = 0; offset < kept.total; offset++) {
            const part = await chats.openingAlternatives({ tree: t, actor: { user: actor.user }, range: { offset, limit: 3 }, card });
            assert.deepEqual(part.alternatives, kept.alternatives.slice(offset, offset + 3), `the page from ${offset}`);
        }
        const copy = kept.alternatives.find(a => a.mes === 'Greeting 3, a copy of the first edit');
        const [here] = await store.chatRead('places', { ids: [(await chats.messageIds([copy.node_id]))[0]] });
        assert.deepEqual([Number(here.group), Number(here.place), Number(here.total)], [10, 3, 3]);

        await store.close();
    });

    test(`${kind}: the cutover's grouping moves each linked opening into its greeting's group in the order it had, the one holding the greeting first`, async () => {
        const store = await engine.Store.open(path.join(root, `engine-grouping-${kind}`));
        const greetings = [{ id: 5, text: 'Greeting 1' }];
        const chats = await ChatEngine.open(store, { ...ivyPeople, greetingModel: async () => ({ greetings, defaultId: 5, defaultEpoch: 0 }) });
        const t = ivy.id;
        const said = (/** @type {string} */ mes, /** @type {Record<string, any>} */ extra = {}) => ({ name: 'Ivy', is_user: false, is_system: false, send_date: '2025-10-10T10:00:00.000Z', mes, extra });
        const ids = [];
        for (const content of [said('Greeting 1, edited', { greeting_id: 5 }), said('plain'), said('Greeting 1'), said('from a deleted one', { greeting_id: 2 })]) {
            ids.push(...(await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: null, contents: [content], actor })).node_ids);
        }
        const internal = await chats.messageIds(ids);
        const { user } = await chats.knownActorIds(actor);
        await store.commit(internal.map(message => ({ kind: 'messagePlace', message, first: false, group: 0, user })));
        const groups = async () => (await store.chatRead('rootGroups', { tree: t })).map(g => Number(g.group));
        assert.deepEqual(await groups(), [0]);

        assert.equal(await chats.groupOpenings({ tree: t, actor }), 3);
        assert.deepEqual(await groups(), [0, 3, 6]);
        const group = async (/** @type {number} */ g) => (await store.chatRead('children', { tree: t, group: g, limit: 10 })).ids;
        assert.deepEqual(await group(6), [internal[2], internal[0]]);
        assert.deepEqual(await group(0), [internal[1]]);
        assert.deepEqual(await group(3), [internal[3]]);
        assert.equal(await chats.groupOpenings({ tree: t, actor }), 0, 'a second run has nothing left to move');
        await store.close();
    });

    test(`${kind}: a new alternative goes where it's put, a graft takes the place of the message it goes above, and a move keeps it among its alternatives`, async () => {
        const store = await engine.Store.open(path.join(root, `engine-places-${kind}`));
        const chats = await ChatEngine.open(store, people);
        const t = cara.id;
        const say = (/** @type {string} */ mes) => ({ ...bot1, mes });
        const [g] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [greeting], actor })).node_ids;
        const [a] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: g, contents: [say('A')], actor })).node_ids;
        const [b] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: g, contents: [say('B')], actor })).node_ids;
        const [c] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: g, contents: [say('C')], actor })).node_ids;
        const texts = async (/** @type {string} */ of) => (await chats.alternatives({ node_id: of })).alternatives.map(x => x.mes);
        assert.deepEqual(await texts(a), ['A', 'B', 'C'], 'new replies go last');

        const [a2] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: g, contents: [say('A, edited')], place: { after: a }, actor })).node_ids;
        const [a3] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: g, contents: [say('A, edited again')], place: { after: a }, actor })).node_ids;
        assert.deepEqual(await texts(a), ['A', 'A, edited again', 'A, edited', 'B', 'C'], 'a copy goes right after what it copies');
        const window = await chats.alternatives({ node_id: a2, offset: 2, limit: 2 });
        assert.deepEqual([window.selected, window.total, window.alternatives.map(x => x.mes)], [2, 5, ['A, edited', 'B']]);

        await chats.appendMessages({ tree: t, treeSpeaker: cara, after: g, contents: [say('first')], place: { first: true }, actor });
        assert.deepEqual((await texts(a)).slice(0, 2), ['first', 'A']);

        assert.deepEqual(await chats.placeMessage({ tree: t, node_id: c, place: { after: a }, actor }), { ok: true });
        assert.deepEqual(await texts(a), ['first', 'A', 'C', 'A, edited again', 'A, edited', 'B']);
        assert.deepEqual(await chats.placeMessage({ tree: t, node_id: a3, place: { after: g }, actor }), { ok: false, reason: 'not an alternative of it' });

        const [x] = (await chats.appendMessages({ tree: t, treeSpeaker: cara, after: b, contents: [user2], actor })).node_ids;
        const grafted = await chats.graftMessage({ tree: t, treeSpeaker: cara, after: g, before: b, content: inserted, actor });
        assert.equal(grafted.ok, true);
        assert.deepEqual(await texts(a), ['first', 'A', 'C', 'A, edited again', 'A, edited', inserted.mes], 'the graft is where B was');
        assert.deepEqual(await texts(b), ['B']);
        assert.deepEqual(await texts(x), [user2.mes]);

        await store.close();
    });
}

oracles.push(await oldStoreOracle('chat-engine/itemization', 'itemization-store.js', () => directories, { files: false }));
const itemizations = oracles[1].store;
const groupPeople = {
    speakers: async ids => new Map(ids.flatMap(id => [cara, ivy].filter(c => c.id === id).map(c => [id, c]))),
    byAvatar: async avatars => new Map(avatars.flatMap(a => [cara, ivy].filter(c => c.avatar === a).map(c => [a, c]))),
};
groupPeople.owners = fakeOwners(groupPeople);

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    testAgainstOld(`${kind}: a group's send keys and itemizations answer as the old store's`, async () => {
        const owner = `group-${kind}`;
        const store = await engine.Store.open(path.join(root, `engine-group-${kind}`));
        const chats = await ChatEngine.open(store, groupPeople);
        let clock = 1_760_090_000_000;
        chats.now = () => (clock += 1000);
        const t = 3n;
        const speak = (c, mes) => ({ name: c.name, is_user: false, is_system: false, send_date: '2025-10-10T10:00:00.000Z', mes, extra: {}, original_avatar: c.avatar, force_avatar: `/thumbnail?type=avatar&file=${encodeURIComponent(c.avatar)}` });
        const you = { name: 'You', is_user: true, is_system: false, send_date: '2025-10-10T10:01:00.000Z', mes: 'Hello both.', extra: {} };
        const [og] = (await tree.addOpeningAlternatives(directories, owner, [speak(cara, 'Hi from Cara.')])).node_ids;
        const [ng] = (await chats.addOpenings({ tree: t, treeSpeaker: null, contents: [speak(cara, 'Hi from Cara.')], actor: { user: actor.user } })).node_ids;
        const rest = [you, speak(ivy, 'Hi from Ivy.'), speak(cara, 'Cara again.')];
        const oldIds = (await tree.appendMessages(directories, owner, og, rest, { sendKeys: ['s1', null, null] })).node_ids;
        const newIds = (await chats.appendMessages({ tree: t, treeSpeaker: null, after: ng, contents: rest, sendKeys: ['s1', null, null], actor })).node_ids;
        const names = new Map([[og, 'g'], [ng, 'g'], ...oldIds.map((id, i) => [id, `m${i}`]), ...newIds.map((id, i) => [id, `m${i}`])]);
        const mapped = value => JSON.parse(JSON.stringify(value), (_, v) => (typeof v === 'string' ? names.get(v) ?? v : v));

        assert.deepEqual(await chats.storedSendKeys(t, ['s1', 'nope', 3]), await tree.storedSendKeys(directories, owner, ['s1', 'nope', 3]));

        const entry = n => ({ mesId: n, rawPrompt: n === 1 ? 'the prompt' : undefined, total: n * 10 });
        for (const i of [1, 2]) {
            assert.equal(await chats.recordItemization({ node_id: newIds[i], entry: entry(i) }), await itemizations.recordItemization(directories, oldIds[i], entry(i)));
        }
        assert.equal(await chats.recordItemization({ node_id: newIds[2], entry: entry(2) }), 'unchanged');
        assert.equal(await chats.recordItemization({ node_id: 'no such message', entry: entry(2) }), 'no-message');
        assert.deepEqual(mapped(await chats.readItemization({ node_id: newIds[2] })), mapped(await itemizations.readItemization(directories, oldIds[2])));
        assert.equal(await chats.readItemization({ node_id: newIds[0] }), null);
        assert.equal((await chats.load({ tree: t, at: newIds[2] })).messages[2].extra[tree.ITEMIZED_PROMPT_FLAG], true);
        assert.equal(await chats.clearItemizations({ batch: 1, pause: 0 }), 2);
        assert.equal(await chats.readItemization({ node_id: newIds[1] }), null);
        assert.equal(await chats.readItemization({ node_id: newIds[2] }), null);
        await store.close();
    });
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    testAgainstOld(`${kind}: every message's id is a UUID, new ones included; a decimal names nothing`, async () => {
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
        const dir = path.join(root, `engine-uuid-${kind}`);
        let store = await engine.Store.open(dir);
        let chats = await ChatEngine.open(store, people);
        const t = cara.id;
        const first = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: null, contents: [greeting], actor: { user: actor.user } });
        const second = await chats.appendMessages({ tree: t, treeSpeaker: cara, after: first.node_ids[0], contents: [user1, bot1], actor });
        const ids = [...first.node_ids, ...second.node_ids];
        for (const id of ids) assert.match(id, uuid);
        assert.equal(new Set(ids).size, 3);
        const resolved = await chats.messageIds(ids);
        assert.ok(resolved.every(r => typeof r === 'bigint'));
        assert.deepEqual(await chats.messageIds(resolved.map(String)), resolved.map(() => null));
        assert.deepEqual((await chats.load({ tree: t, at: resolved.map(String)[2], session: actor.session })), null);
        const shown = await chats.load({ tree: t, at: ids[2], session: actor.session });
        assert.deepEqual(shown.messages.map(m => m.node_id), ids);
        assert.equal(shown.node_id, ids[2]);
        await store.close();
        store = await engine.Store.open(dir);
        chats = await ChatEngine.open(store, people);
        assert.deepEqual(await chats.messageIds(ids), resolved);
        assert.deepEqual((await chats.load({ tree: t, at: ids[2], session: actor.session })).messages.map(m => m.node_id), ids);
        await store.close();
    });
}
