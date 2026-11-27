import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { loadEngine } from '../engine/load.js';
import { fakeOwners } from './chat-test-people.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const { ChatEngine } = await import('./chat-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'chat-same-swipe-test-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ivy = { id: 2n, name: 'Ivy', avatar: 'ivy.png' };
const rowan = { id: 3n, name: 'Ivy', avatar: 'rowan.png' };
const cast = [ivy, rowan];
const greetings = [{ id: 5, text: 'Greeting 1' }, { id: 7, text: 'Greeting 2' }, { id: 9, text: 'Greeting 3' }];
const people = {
    speakers: async (/** @type {bigint[]} */ ids) => new Map(cast.filter(c => ids.includes(c.id)).map(c => [c.id, c])),
    byAvatar: async (/** @type {string[]} */ avatars) => new Map(cast.filter(c => avatars.includes(c.avatar)).map(c => [c.avatar, c])),
    greetingModel: async () => ({ greetings, defaultId: 5, defaultEpoch: 0 }),
};
/** @type {any} */ (people).owners = fakeOwners(people);
const a = { user: 'tester', session: '0190a1b2-0000-7000-8000-0000000000c1' };
const said = (/** @type {string} */ mes, /** @type {Record<string, any>} */ extra = {}) => ({ name: mes.startsWith('u') ? 'You' : 'Ivy', is_user: mes.startsWith('u'), is_system: false, mes, extra });

let n = 0;
/**
 * @param {any} engine
 */
async function fresh(engine) {
    const store = await engine.Store.open(path.join(root, `s${n++}`));
    const chats = await ChatEngine.open(store, /** @type {any} */ (people));
    let clock = 1_760_090_000_000;
    chats.now = () => (clock += 1000);
    const t = ivy.id;
    /** @type {Record<string, string>} */
    const id = {};
    const send = async (/** @type {string | null} */ after, /** @type {(string | Record<string, any>)[]} */ given) => {
        const contents = given.map(x => (typeof x === 'string' ? said(x) : x));
        const ids = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: after === null ? null : id[after], contents, actor: a })).node_ids;
        contents.forEach((x, i) => (id[x.mes] = ids[i]));
    };
    const visiblePath = async () => {
        const at = (await chats.pointer(a.session))?.at ?? null;
        return (await chats.load({ tree: t, at })).messages.map((/** @type {any} */ m) => m.mes);
    };
    const textOf = async (/** @type {string} */ node) => {
        const [s] = (await chats.stored((await chats.messageIds([node])).filter(x => x !== null))).values();
        return (await chats.decoded([s]))[0].mes;
    };
    const edit = (/** @type {string} */ node, /** @type {string} */ mes, finished = true) => chats.editMessages({ tree: t, treeSpeaker: ivy, edits: [{ node_id: node, patch: { mes }, finished }], actor: a });
    const card = async () => chats.cardGreetings(t);
    const under = async (/** @type {string | null} */ node) => chats.externalIds(await chats.children(t, node === null ? null : (await chats.messageIds([node]))[0]));
    const chosen = async () => {
        const [session] = await store.chatQuery('ids', { space: 1, keys: [a.session] });
        return chats.cardChoice(session, t);
    };
    return { store, chats, t, id, send, visiblePath, textOf, edit, under, card, chosen };
}

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: merges a finished reply edit into the identical swipe`, async () => {
        const { store, chats, t, id, send, visiblePath, textOf, edit, under } = await fresh(engine);
        await send(null, ['g']);
        await send('g', ['u1', 'b1', 'u2']);
        await send('u1', ['b1x']);
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1x']);

        const typed = await edit(id.b1x, 'b1', false);
        assert.deepEqual(typed.rejected, [{ node_id: id.b1x, reason: 'an alternative with this text already exists', same: { node_id: id.b1 } }]);
        assert.deepEqual(typed.sameTextSwipes, []);
        assert.equal(await textOf(id.b1x), 'b1x');
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1x'], 'an edit still being typed moves no one');

        const done = await edit(id.b1x, 'b1');
        assert.deepEqual([done.applied, done.rejected, done.sameTextSwipes], [0, [], [{ node_id: id.b1x, same: { node_id: id.b1 } }]]);
        assert.deepEqual(await under(id.u1), [id.b1], 'the edited message is merged into the one with its text');
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1', 'u2'], 'the session shows the one with that text, with what is under it');
        assert.deepEqual((await edit(id.b1x, 'b1x!')).rejected, [{ node_id: id.b1x, reason: 'unknown node' }], 'an edit of the merged message from elsewhere finds no message');
        assert.deepEqual(await under(id.u1), [id.b1]);

        await send('u1', ['b1y']);
        for (const text of [' b1', 'b1 ', 'b1\n']) {
            const kept = await edit(id.b1y, text);
            assert.deepEqual([kept.applied, kept.sameTextSwipes], [1, []], `${JSON.stringify(text)} differs from "b1"`);
            assert.equal(await textOf(id.b1y), text);
        }

        await chats.select({ tree: t, node_id: id.b1y, actor: a });
        assert.equal(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: id.u1, content: said('b1!'), typing: false, actor: a }), null);
        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: id.u1, content: said('b1'), typing: false, actor: a }), { node_id: id.b1 }, 'a new alternative typed with a reply\'s text is that reply');
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1', 'u2']);
        assert.deepEqual(await under(id.u1), [id.b1, id.b1y]);
        await store.close();
    });

    test(`${kind}: leaves one message after a new swipe is edited back to the text it was made from`, async () => {
        const { store, chats, t, id, send, visiblePath, edit, under } = await fresh(engine);
        await send(null, ['g', 'u1', 'A']);
        [id.B] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.u1, contents: [said('B')], insertAt: { after: id.A }, actor: a })).node_ids;
        assert.deepEqual(await under(id.u1), [id.A, id.B]);
        await edit(id.B, 'A');
        assert.deepEqual(await under(id.u1), [id.A]);
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'A']);
        await store.close();
    });

    test(`${kind}: moves what is under a merged swipe, and its bookmarks, to the swipe it merges into`, async () => {
        const { store, chats, t, id, send, visiblePath, edit, under } = await fresh(engine);
        await send(null, ['g', 'u1', 'b1', 'u2', 'their end']);
        await send('b1', ['target child']);
        await send('u1', ['b1x', 'my child', 'my end']);
        await send('b1x', ['u2!', 'my other end']);
        await chats.select({ tree: t, node_id: id['my child'], actor: a });
        const mark = async (/** @type {string} */ node, /** @type {string} */ name) => assert.ok((await chats.createBookmark({ tree: t, node_id: id[node], name, actor: a })).ok);
        await mark('my end', 'Continuation');
        await mark('b1x', 'Edited');
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1x', 'my child', 'my end']);

        await edit(id.b1x, 'b1');
        assert.deepEqual(await under(id.u1), [id.b1]);
        assert.deepEqual(await under(id.b1), [id.u2, id['target child'], id['my child'], id['u2!']], 'every message under it moves');
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1', 'my child', 'my end']);
        const at = Object.fromEntries((await chats.bookmarks({ tree: t, limit: 10 })).rows.map((/** @type {any} */ b) => [b.name, b.at]));
        assert.deepEqual(at, { Continuation: id['my end'], Edited: id.b1 }, 'a bookmark keeps its message, and the merged message\'s goes to the one it merged into');
        await store.close();
    });

    test(`${kind}: merges what is under a merged swipe into what is under the swipe it merges into`, async () => {
        const { store, chats, t, id, send, visiblePath, edit, under } = await fresh(engine);
        await send(null, ['g', 'u1', 'b1', 'u2', 'their end']);
        await send('u1', ['b1x']);
        const [mine, end] = (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after: id.b1x, contents: [said('u2'), said('my end')], actor: a })).node_ids;
        assert.notEqual(mine, id.u2);
        assert.ok((await chats.createBookmark({ tree: t, node_id: mine, name: 'Mine', actor: a })).ok);
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1x', 'u2', 'my end']);

        await edit(id.b1x, 'b1');
        assert.deepEqual(await under(id.b1), [id.u2], 'a message under it with the text and author of one there merges into that one');
        assert.deepEqual(await under(id.u2), [id['their end'], end]);
        assert.deepEqual(await visiblePath(), ['g', 'u1', 'b1', 'u2', 'my end']);
        assert.equal((await chats.bookmarks({ tree: t, limit: 10 })).rows[0].at, id.u2);
        await store.close();
    });

    test(`${kind}: matches an edited greeting to the identical stored greeting`, async () => {
        const { store, id, send, visiblePath, textOf, edit, under } = await fresh(engine);
        await send(null, ['Own A']);
        await send(null, ['Own B']);
        await send('Own B', ['u1']);
        assert.deepEqual(await visiblePath(), ['Own B', 'u1']);

        assert.deepEqual((await edit(id['Own B'], 'Own A', false)).rejected.map(r => r.same), [{ node_id: id['Own A'] }]);
        const done = await edit(id['Own B'], 'Own A');
        assert.deepEqual(done.sameTextSwipes, [{ node_id: id['Own B'], same: { node_id: id['Own A'] } }]);
        assert.deepEqual(await under(null), [id['Own A']]);
        assert.deepEqual(await visiblePath(), ['Own A', 'u1']);

        await send(null, ['Own C']);
        const spaced = await edit(id['Own C'], 'Own A ');
        assert.deepEqual([spaced.applied, spaced.sameTextSwipes], [1, []]);
        assert.equal(await textOf(id['Own C']), 'Own A ');
        await store.close();
    });

    test(`${kind}: matches an edited greeting to the identical card greeting`, async () => {
        const { store, chats, t, id, send, visiblePath, textOf, edit, under, card, chosen } = await fresh(engine);
        const offered = async () => (/** @type {any} */ (await chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 10 }, card: await card() }))).swipes.map((/** @type {any} */ x) => [x.mes, x.node_id === null]);
        const before = await offered();
        await send(null, [said('Greeting 2, edited', { greeting_id: 7 })]);
        assert.deepEqual(await visiblePath(), ['Greeting 2, edited']);

        const done = await edit(id['Greeting 2, edited'], 'Greeting 2');
        assert.deepEqual([done.applied, done.sameTextSwipes], [0, [{ node_id: id['Greeting 2, edited'], same: { greeting_id: 7 } }]]);
        assert.deepEqual(await under(null), [], 'the edited opening is merged into the greeting');
        assert.deepEqual(await visiblePath(), [], 'with nothing after the opening, the session is at the root');
        assert.deepEqual(await chosen(), { card: t, id: 7, epoch: 0 });
        assert.deepEqual(await offered(), before, 'and nothing is stored');

        await send(null, [said('Greeting 2, again', { greeting_id: 7 })]);
        const spaced = await edit(id['Greeting 2, again'], 'Greeting 2 ');
        assert.deepEqual([spaced.applied, spaced.sameTextSwipes], [1, []]);
        assert.equal(await textOf(id['Greeting 2, again']), 'Greeting 2 ');
        await store.close();
    });

    test(`${kind}: moves the conversation under a matched card greeting`, async () => {
        const { store, chats, t, id, send, visiblePath, textOf, edit, under, card, chosen } = await fresh(engine);
        await send(null, [said('Greeting 2, edited', { greeting_id: 7 }), 'u1', 'b1']);
        await send('u1', ['b1x']);
        const made = await chats.createBookmark({ tree: t, node_id: id.b1x, name: 'Branch', actor: a });
        assert.ok(made.ok);
        assert.ok((await chats.createBookmark({ tree: t, node_id: id['Greeting 2, edited'], name: 'Opening', actor: a })).ok);
        assert.deepEqual(await visiblePath(), ['Greeting 2, edited', 'u1', 'b1x']);

        const done = await edit(id['Greeting 2, edited'], 'Greeting 2');
        assert.equal(done.applied, 0);
        const [held] = done.sameTextSwipes.map((/** @type {any} */ x) => x.same.node_id);
        assert.deepEqual(done.sameTextSwipes, [{ node_id: id['Greeting 2, edited'], same: { node_id: held } }]);
        assert.notEqual(held, id['Greeting 2, edited']);
        assert.deepEqual(await under(null), [held], 'the edited opening is merged into the greeting');
        assert.equal(await textOf(held), 'Greeting 2');
        const [stored] = (await chats.stored((await chats.messageIds([held])).filter(x => x !== null))).values();
        assert.equal((await chats.decoded([stored]))[0].extra.greeting_id, 7);
        assert.deepEqual(await visiblePath(), ['Greeting 2', 'u1', 'b1x'], 'the conversation goes under the greeting');
        assert.equal(await chosen(), null);
        const [u1, greeting] = await chats.messageIds([id.u1, held]);
        assert.equal((await chats.stored([(u1)])).get(u1).parent, greeting);
        const at = Object.fromEntries((await chats.bookmarks({ tree: t, limit: 10 })).rows.map((/** @type {any} */ b) => [b.name, b.at]));
        assert.deepEqual(at, { Branch: id.b1x, Opening: held });

        const firstMessageSwipes = /** @type {any} */ (await chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 10 }, card: await card() }));
        assert.deepEqual(firstMessageSwipes.swipes.map((/** @type {any} */ x) => [x.mes, x.node_id === null]), [['Greeting 1', true], ['Greeting 2', false], ['Greeting 3', true]], 'the greeting is offered once, stored');
        assert.equal(firstMessageSwipes.swipes[firstMessageSwipes.default_index].node_id, held);
        await store.close();
    });

    test(`${kind}: matches an edited card greeting to the identical swipe`, async () => {
        const { store, chats, t, id, send, visiblePath, chosen } = await fresh(engine);
        await send(null, ['Own A']);
        const count = async () => (await chats.children(t, null)).length;
        const from = (/** @type {number} */ greetingId, /** @type {string} */ mes) => said(mes, { greeting_id: greetingId });

        assert.equal(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, 'Greeting 1'), typing: false, actor: a }), null, 'a greeting unedited is itself');
        assert.equal(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, 'Own A '), typing: false, actor: a }), null);
        assert.equal(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, ' Greeting 2'), typing: false, actor: a }), null);

        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, 'Own A'), typing: true, actor: a }), { node_id: id['Own A'] });
        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, 'Greeting 2'), typing: true, actor: a }), { greeting_id: 7 });
        assert.deepEqual(await visiblePath(), ['Own A'], 'while typed, the session stays');

        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, 'Greeting 2'), typing: false, actor: a }), { greeting_id: 7 });
        assert.deepEqual([await visiblePath(), await chosen()], [[], { card: t, id: 7, epoch: 0 }]);
        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(9, 'Own A'), typing: false, actor: a }), { node_id: id['Own A'] });
        assert.deepEqual(await visiblePath(), ['Own A']);
        assert.equal(await count(), 1, 'nothing is stored');

        await send(null, [said('Greeting 3', { greeting_id: 9 })]);
        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: from(5, 'Greeting 3'), typing: false, actor: a }), { node_id: id['Greeting 3'] }, 'a greeting held by a stored opening is that opening');
        await store.close();
    });
    test(`${kind}: keeps an edit whose match has another author`, async () => {
        const { store, chats, t, id, send, visiblePath, textOf, edit } = await fresh(engine);
        const as = (/** @type {string} */ mes, /** @type {Record<string, any>} */ who) => ({ ...said(mes), ...who });
        await send(null, ['g']);
        await send('g', [as('hi', { is_user: true, name: 'You', persona: 'a.png' })]);
        await send('g', [as('hi there', { is_user: true, name: 'You', persona: 'b.png' })]);
        await send('g', [as('hello', { is_user: true, name: 'You', persona: 'a.png' })]);
        assert.deepEqual(await visiblePath(), ['g', 'hello']);

        const otherPersona = await edit(id['hi there'], 'hi');
        assert.deepEqual([otherPersona.applied, otherPersona.sameTextSwipes], [1, []], 'a persona with the same name is another author');
        assert.equal(await textOf(id['hi there']), 'hi');
        const samePersona = await edit(id.hello, 'hi');
        assert.deepEqual(samePersona.sameTextSwipes, [{ node_id: id.hello, same: { node_id: id.hi } }]);
        assert.deepEqual(await visiblePath(), ['g', 'hi']);

        await send('hi', [as('b1', { original_avatar: rowan.avatar }), 'b2']);
        const otherCharacter = await edit(id.b2, 'b1');
        assert.deepEqual([otherCharacter.applied, otherCharacter.sameTextSwipes], [1, []], 'a character with the same name is another author');
        assert.equal(await textOf(id.b2), 'b1');
        assert.equal(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: id.hi, content: said('b1'), typing: false, actor: a }), null);
        assert.deepEqual(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: id.hi, content: as('b1', { original_avatar: rowan.avatar }), typing: false, actor: a }), { node_id: id.b1 });
        await store.close();
    });

    test(`${kind}: treats the character as a card greeting's author`, async () => {
        const { store, chats, t, id, send, visiblePath, textOf, edit, chosen } = await fresh(engine);
        await send(null, [{ ...said('Mine'), is_user: true, name: 'You', persona: 'a.png' }]);
        await send(null, [{ ...said('Theirs'), original_avatar: rowan.avatar }]);
        assert.deepEqual([(await edit(id.Mine, 'Greeting 2')).sameTextSwipes, await textOf(id.Mine)], [[], 'Greeting 2']);
        assert.deepEqual([(await edit(id.Theirs, 'Greeting 3')).sameTextSwipes, await textOf(id.Theirs)], [[], 'Greeting 3']);
        assert.equal(await chats.showSameSwipe({ tree: t, treeSpeaker: ivy, after: null, content: { ...said('Greeting 2', { greeting_id: 5 }), is_user: true, persona: 'b.png' }, typing: false, actor: a }), null);
        assert.deepEqual(await visiblePath(), ['Greeting 3'], 'the session stays on the edited opening');
        assert.equal(await chosen(), null);
        await store.close();
    });

    test(`${kind}: does not link a greeting differing only in whitespace`, async () => {
        const { store, chats, t, id, send, card } = await fresh(engine);
        await send(null, [said(' Greeting 2\n', { greeting_id: 7 })]);
        const [firstMessage] = await chats.firstMessages(t);
        assert.deepEqual(firstMessage.message.extra, { greeting_id: 7 }, 'it keeps the greeting it came from, unlinked');
        const listed = async () => (/** @type {any} */ (await chats.firstMessageSwipes({ tree: t, actor: a, range: { limit: 10 }, card: await card() }))).swipes.map((/** @type {any} */ x) => [x.mes, x.node_id === null]);
        assert.deepEqual(await listed(), [['Greeting 1', true], ['Greeting 2', true], [' Greeting 2\n', false], ['Greeting 3', true]]);
        await chats.editMessages({ tree: t, treeSpeaker: ivy, edits: [{ node_id: id[' Greeting 2\n'], patch: { mes: 'Greeting 3 ' }, finished: true }], actor: a });
        assert.deepEqual(await listed(), [['Greeting 1', true], ['Greeting 2', true], ['Greeting 3 ', false], ['Greeting 3', true]], 'an edit is linked the same way');
        await store.close();
    });

    test(`${kind}: matches a sent message to the swipe with its text and author`, async () => {
        const { store, chats, t, id, send } = await fresh(engine);
        const user = (/** @type {string} */ name, /** @type {string} */ persona) => ({ ...said('u1'), is_user: true, name, persona });
        const append = async (/** @type {Record<string, any>} */ content, after = id.g) => (await chats.appendMessages({ tree: t, treeSpeaker: ivy, after, contents: [content], actor: a })).node_ids[0];
        await send(null, ['g']);
        const first = await append(user('You', 'a.png'));
        assert.equal(await append(user('Renamed', 'a.png')), first, 'the same persona under another name');
        assert.notEqual(await append(user('You', 'b.png')), first, 'another persona with the same name');
        const unrecorded = await append({ ...said('u1'), is_user: true, name: 'You' });
        assert.notEqual(unrecorded, first);
        assert.equal(await append({ ...said('u1'), is_user: true, name: 'Renamed' }), unrecorded, 'messages that record no persona are one author');
        const reply = await append(said('b1'), first);
        assert.equal(await append({ ...said('b1'), name: 'Renamed' }, first), reply, 'the same character under another name');
        assert.notEqual(await append({ ...said('b1'), original_avatar: rowan.avatar }, first), reply, 'another character with the same name');
        await store.close();
    });

    test(`${kind}: matches a grafted message to the swipe with its text and author`, async () => {
        const { store, chats, t, id, send } = await fresh(engine);
        await send(null, ['g']);
        await send('g', ['u1', 'b1']);
        await send('g', ['x']);
        const graft = async (/** @type {Record<string, any>} */ content) => (/** @type {any} */ (await chats.graftMessage({ tree: t, treeSpeaker: ivy, after: id.g, before: id.u1, content, actor: a }))).node_id;
        assert.equal(await graft({ ...said('x'), name: 'Renamed' }), id.x);
        assert.notEqual(await graft({ ...said('x'), original_avatar: rowan.avatar }), id.x);
        await store.close();
    });

    test(`${kind}: matches an added greeting to the stored one with its text and author`, async () => {
        const { store, chats, t } = await fresh(engine);
        const add = async (/** @type {Record<string, any>} */ content) => (await chats.addFirstMessages({ tree: t, treeSpeaker: ivy, contents: [content], actor: { user: a.user } })).node_ids[0];
        const hi = await add(said('Hi'));
        assert.equal(await add({ ...said('Hi'), name: 'Renamed' }), hi);
        const theirs = await add({ ...said('Hi'), original_avatar: rowan.avatar });
        assert.notEqual(theirs, hi, 'another character with the same name');
        const mine = await add({ ...said('Hi'), is_user: true, name: 'You', persona: 'a.png' });
        assert.notEqual(mine, hi);
        assert.equal(await add({ ...said('Hi'), is_user: true, name: 'Renamed', persona: 'a.png' }), mine);
        assert.notEqual(await add({ ...said('Hi'), is_user: true, name: 'You', persona: 'b.png' }), mine);
        await store.close();
    });

    test(`${kind}: separates and merges imported swipes by author, not name`, async () => {
        const { store, chats, t } = await fresh(engine);
        const child = async (/** @type {string | null} */ parent) => {
            const [p] = parent === null ? [null] : await chats.messageIds([parent]);
            return chats.externalIds(await chats.children(t, p));
        };
        const imported = async (/** @type {Record<string, any>[]} */ messages) => /** @type {any} */ (await chats.importChat({ tree: t, treeSpeaker: ivy, name: null, messages, metadata: {}, actor: a, bookmark: false })).node_ids;
        const [g1, u1] = await imported([said('g'), { ...said('u1'), is_user: true, name: 'You', persona: 'a.png' }]);
        const [g2, u2] = await imported([{ ...said('g'), name: 'Renamed' }, { ...said('u1'), is_user: true, name: 'Renamed', persona: 'a.png' }]);
        assert.deepEqual([g2, u2], [g1, u1], 'the same authors under other names');
        const [g3, u3] = await imported([{ ...said('g'), original_avatar: rowan.avatar }, { ...said('u1'), is_user: true, name: 'You', persona: 'b.png' }]);
        assert.notEqual(g3, g1, 'another character with the same name');
        assert.deepEqual(await child(g3), [u3]);
        const [, u4] = await imported([said('g'), { ...said('u1'), is_user: true, name: 'You', persona: 'b.png' }]);
        assert.notEqual(u4, u1, 'another persona with the same name');
        assert.deepEqual((await child(null)).length, 2);
        assert.deepEqual((await child(g1)).length, 2);
        await store.close();
    });
}
