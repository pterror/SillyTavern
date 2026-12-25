import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import * as v from 'valibot';
import { actions as binActions } from '@st/bin/protocol';
import { chatsFeature } from '@st/chats/server';
import { BOX_VIEW, CHANGES_VIEW, EDITS_VIEW, MESSAGES_VIEW, actions, queries } from '@st/chats/protocol';
import { emptyUser } from '../tests/converted-user.fixture.js';
import { chatChanges } from './chats-changes.js';
import { chatReads } from './chats-reads.js';
import { applyGreetingsModelToCard } from './greeting-list.js';
import { TYPE } from './library-codes.js';
import { binPorts } from './library-ports.js';
import { openSettingsDocument } from './settings-document.js';

const user = await emptyUser('st-chats-feature-test-');
const { store, directories } = user;
const { lib, chats } = store;
await openSettingsDocument(directories, 'u');
afterAll(() => user.close());

/** @type {string[]} */
const deleted = [];
const feature = chatsFeature({
    ...chatReads({ nameStylesFor: async () => ({ styles: {}, things: {} }) }),
    ...chatChanges({
        shows: (context, history) => { /** @type {any} */ (context).chat = { tree: history }; },
        historyDeleted: async (_, history) => void deleted.push(history),
    }),
});

/**
 * @param {string} name
 * @param {string[]} [greetings] the first is the default
 * @returns {Promise<string>} the character's id
 */
async function character(name, greetings = []) {
    const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name}, described`, extensions: {} } };
    applyGreetingsModelToCard(card, { greetings, defaultIndex: greetings.length ? 0 : null });
    return String((await lib.writeCard({ avatar: `${name}.png` }, JSON.stringify(card))).id);
}

/**
 * A view's value with its kept entities (`packages/server-ui/src/kept.ts`) read.
 * @param {any} value
 * @returns {any}
 */
function plain(value) {
    if (Array.isArray(value)) return value.map(plain);
    if (value === null || typeof value !== 'object') return value;
    if (typeof value.read === 'function') return plain(value.read());
    return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, plain(field)]));
}

/** A tab: its actions answer the outcome, or throw what the user is told. */
function tab() {
    const session = crypto.randomUUID();
    /** @type {any} */
    const context = { user: { handle: 'u', directories }, session, actsFor: session, device: null, chat: null, upload: null };
    return {
        session,
        get history() {
            return context.chat.tree;
        },
        /** @param {keyof typeof actions} type @param {object} payload */
        async act(type, payload = {}) {
            const done = /** @type {any} */ (await feature.actions[type](context, v.parse(/** @type {any} */ (actions[type]), payload)));
            if ('rejected' in done) throw new Error(done.rejected);
            return done.outcome;
        },
        /** @param {keyof typeof queries} type @param {object} payload */
        ask: async (type, payload) => /** @type {any} */ (feature.queries[type].run(context, v.parse(/** @type {any} */ (queries[type]), payload))),
        /** The whole line, the last message first, with the unsent text as `draft`. */
        async line() {
            /** @type {any} */
            let line;
            for await (const part of /** @type {any} */ (feature.views[MESSAGES_VIEW])(context)) line = plain(part);
            const messages = [...line.blocks.flatMap((/** @type {any} */ block) => block.messages), ...line.end]
                .map(message => ({ ...message, name: message.name ?? line.speakers[message.speaker].name }));
            return { ...line, messages: messages.reverse(), draft: await this.box() };
        },
        box: async () => /** @type {any} */ (await /** @type {any} */ (feature.views[BOX_VIEW])(context)),
        edits: async () => /** @type {any} */ (await /** @type {any} */ (feature.views[EDITS_VIEW])(context)),
        changes: async () => /** @type {any} */ (await /** @type {any} */ (feature.views[CHANGES_VIEW])(context)),
        async texts() {
            const line = await this.line();
            return line.messages.map((/** @type {any} */ m) => m.text).reverse();
        },
    };
}

const ann = await character('Ann', ['Hi, I am {{char}}.', 'Hello again.']);
const bob = await character('Bob', ['Bob here.']);
const cat = await character('Cat');
const only = (/** @type {string} */ id) => ({ people: [{ character: id }] });

test('a chat starts on the greeting of who is there, which is stored under the first message', async () => {
    const t = tab();
    await t.act('chats.start', only(ann));
    const start = await t.line();
    assert.equal(start.at, null);
    assert.deepEqual(start.present, [{ id: ann, avatar: 'Ann.png', name: 'Ann', muted: false }]);
    assert.deepEqual(start.messages.map((/** @type {any} */ m) => [m.message, m.greeting.speaker, m.speaker, m.role, m.text, m.index, m.count]), [[null, ann, ann, 'assistant', 'Hi, I am {{char}}.', 0, 2]]);
    assert.deepEqual(start.macros[0].values, { '{{char}}': 'Ann' });
    assert.deepEqual(await chats.hasFirstMessages(BigInt(t.history)), false, 'looking at a start stores nothing');

    const { messages: [sent] } = await t.act('messages.add', { history: t.history, after: null, greeting: start.messages[0].greeting, messages: [{ text: 'Hello.' }] });
    const line = await t.line();
    assert.equal(line.at, sent);
    assert.deepEqual(line.messages.map((/** @type {any} */ m) => [m.text, m.role, m.speaker]), [['Hello.', 'user', 'nobody'], ['Hi, I am {{char}}.', 'assistant', ann]]);
    assert.ok(line.messages[1].message);
});

test('an edited greeting takes the place of the card\'s there, whether or not something was written under it', async () => {
    const gil = await character('Gil', ['Gil here.', 'Gil again.']);
    const [t, other] = [tab(), tab()];
    await t.act('chats.start', only(gil));
    const { history } = t;
    const [{ greeting }] = (await t.line()).messages;
    const of = { greeting };
    const shown = async () => (await t.line()).messages.at(-1);
    const typed = (/** @type {string} */ from, /** @type {string} */ text) => ({ history, of, text, changes: [{ from: 0, to: from.length, insert: text, deleted: from }], change: 'page/1' });

    await t.act('messages.draftEdit', typed('Gil here.', 'Hi there.'));
    await other.act('chats.start', only(gil));
    assert.deepEqual(Object.values((await other.edits()).edits), ['Hi there.']);
    await t.act('messages.draftEdit', typed('Hi there.', 'Gil here.'));
    assert.deepEqual([(await t.edits()).edits, (await shown()).message], [{}, null], 'an edit that changes nothing stores nothing');

    await t.act('messages.draftEdit', typed('Gil here.', 'Hi there.'));
    await t.act('messages.finishEdit', { history, of });
    const edited = await shown();
    assert.ok(edited.message);
    assert.deepEqual([edited.text, edited.count], ['Hi there.', 2]);
    await t.act('messages.edit', { history, edits: [{ message: edited.message, text: 'Hi again.' }] });
    assert.deepEqual([(await shown()).text, (await shown()).count], ['Hi again.', 2]);
    assert.equal((await lib.greetingModel(BigInt(gil))).greetings[0].text, 'Gil here.');

    await t.act('messages.show', { history, to: { message: edited.message }, side: 'after' });
    const second = await shown();
    assert.deepEqual([second.text, second.message], ['Gil again.', null]);
    const { greeting: stored } = await t.act('messages.add', { history, after: null, greeting: second.greeting, messages: [{ text: 'Gil?' }] });
    await t.act('messages.edit', { history, edits: [{ message: stored, text: 'Gil once more.' }] });
    assert.deepEqual([(await shown()).text, (await shown()).count], ['Gil once more.', 2]);
});

test('files wait where they were attached, in every tab, until they are sent or taken off', async () => {
    const [t, other] = [tab(), tab()];
    await t.act('chats.start', only(await character('Hal')));
    const start = t.history;
    const file = (/** @type {string} */ name) => ({ list: 'media', entry: { url: `user/images/${name}.png`, type: 'image' } });
    const waiting = async (/** @type {ReturnType<typeof tab>} */ of) => (await of.box()).files.map((/** @type {any} */ { entry }) => entry.url.match(/\w+(?=\.png)/)[0]);
    await t.act('chats.waitingFiles', { history: start, owner: (await t.box()).owner, add: [file('a')] });
    await t.act('chats.join', { history: start, character: ann });
    assert.deepEqual(await waiting(t), ['a'], 'they come along to the start with someone else');
    const { history } = t;
    const { owner } = await t.box();
    await other.act('chats.open', { history, at: null });
    await other.act('chats.waitingFiles', { history, owner, add: [file('b'), file('c')], remove: [file('a').entry.url] });
    assert.deepEqual(await waiting(t), ['b', 'c']);
    const { messages: [sent] } = await t.act('messages.add', {
        history, after: null, draft: { owner, text: '', changes: [] }, messages: [{ text: 'Look', extra: { media: [file('b').entry] } }],
    });
    assert.deepEqual([(await t.line()).at, await waiting(t)], [sent, []]);
    await t.act('chats.open', { history, at: null });
    assert.deepEqual(await waiting(t), ['c'], 'what wasn’t sent still waits there');
});

test('what the states of a line change is told in order, without what changes nothing', async () => {
    const t = tab();
    await t.act('chats.start', only(await character('Ida')));
    const { history } = t;
    const said = async (/** @type {string | null} */ after, /** @type {string} */ text) =>
        (await t.act('messages.add', { history, after, messages: [{ text }] })).messages[0];
    const one = await said(null, 'One');
    const two = await said(one, 'Two');
    const three = await said(two, 'Three');
    const hold = (/** @type {string | null} */ at, /** @type {object} */ change) => t.act('chats.hold', { history, at, ...change });
    await hold(null, { set: { 'note:a': { text: 'Rain' } } });
    await hold(two, { set: { 'note:a': { text: 'Snow' } } });
    await hold(three, { unset: ['note:a'] });
    // Set and taken back at the same state.
    await hold(one, { set: { 'note:b': { text: 'Wind' } } });
    await hold(one, { unset: ['note:b'] });
    const changes = [
        { at: null, key: 'note:a', value: { text: 'Rain' } },
        { at: two, key: 'note:a', value: { text: 'Snow' } },
        { at: three, key: 'note:a' },
    ];
    assert.deepEqual(await t.changes(), { history, changes });
    await said(one, 'Something else');
    assert.deepEqual((await t.changes()).changes, changes.slice(0, 1), 'only those of the line shown');
});

test('a new chat with the same people begins in the same history, and one with others in another', async () => {
    const [a, b, c] = [tab(), tab(), tab()];
    await a.act('chats.start', only(cat));
    await b.act('chats.start', only(cat));
    await c.act('chats.start', { people: [{ character: cat }, { character: bob }] });
    assert.equal(a.history, b.history);
    assert.notEqual(a.history, c.history);
});

test('who joins at a start brings the tab to the start with them, along with what is typed', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const alone = t.history;
    await t.act('chats.draft', { history: alone, owner: { root: true }, text: 'Hey', changes: [{ from: 0, to: 0, insert: 'Hey', deleted: '' }] });
    await t.act('chats.join', { history: alone, character: ann });
    assert.notEqual(t.history, alone);
    const line = await t.line();
    assert.deepEqual(line.present.map((/** @type {any} */ p) => p.id), [cat, ann]);
    assert.equal(line.draft.text, 'Hey');
    const both = t.history;
    await t.act('chats.leave', { history: both, character: ann });
    const after = await t.line();
    assert.deepEqual([after.present.map((/** @type {any} */ p) => p.id), after.draft.text], [[cat], 'Hey']);
    assert.deepEqual((await lib.entities([BigInt(both)], { fields: [], lists: [] })), [null], 'the start nobody used is gone');
});

test('a start left stays while something uses it', async () => {
    const eli = await character('Eli');
    const left = async (/** @type {(t: ReturnType<typeof tab>) => Promise<unknown>} */ use) => {
        const t = tab();
        await t.act('chats.start', only(eli));
        const { history } = t;
        await use(t);
        await t.act('chats.join', { history, character: bob });
        assert.notEqual(t.history, history);
        return history;
    };
    const there = async (/** @type {string} */ history) => (await lib.entities([BigInt(history)], { fields: [], lists: [] }))[0] !== null;
    assert.equal(await there(await left(async () => {})), false);
    const other = tab();
    const shared = await left(() => other.act('chats.start', only(eli)));
    assert.equal(await there(shared), true);
    const named = await left(t => t.act('chats.describe', { history: t.history, name: 'Mine' }));
    assert.equal(await there(named), true);
});

test('a new chat isn\'t in a history that has a name, a picture, tags or the favorite mark', async () => {
    const fia = await character('Fia');
    const tag = lib.nextId++;
    await lib.store.commit([{ kind: 'entityCreate', entity: tag, type: TYPE.tag, key: 'old-group', added: 0 }]);
    const begun = async () => {
        const t = tab();
        await t.act('chats.start', only(fia));
        return t;
    };
    const seen = new Set();
    for (const as of [{ name: 'Old group' }, { picture: 'user/images/group.png' }, { favorite: true }, null]) {
        const t = await begun();
        const { history } = t;
        assert.equal(seen.has(history), false);
        seen.add(history);
        if (as) await t.act('chats.describe', { history, ...as });
        else await lib.store.commit([{ kind: 'tagAssign', entity: BigInt(history), tag, assigned: true }]);
    }
    const plain = await begun();
    assert.equal(seen.has(plain.history), false);

    await plain.act('chats.describe', { history: plain.history, name: 'Mine', favorite: true });
    await plain.act('chats.describe', { history: plain.history, name: null, favorite: false });
    assert.equal((await begun()).history, plain.history, 'no longer described');
});

test('who joins, leaves or is muted at a message does so from there on', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [first] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'One' }] });
    const { messages: [second] } = await t.act('messages.add', { history, after: first, messages: [{ text: 'Two' }] });
    await t.act('chats.join', { history, character: bob, muted: true });
    await t.act('chats.arrange', { history, people: [{ character: bob, muted: false }, { character: cat, muted: true }] });
    assert.equal(t.history, history);
    const at = async (/** @type {string | null} */ point) => (await t.ask('chats.present', { history, at: point })).map((/** @type {any} */ p) => [p.id, p.muted]);
    assert.deepEqual(await at(second), [[bob, false], [cat, true]]);
    assert.deepEqual(await at(first), [[cat, false]]);
    assert.deepEqual(await at(null), [[cat, false]]);
    await t.act('chats.leave', { history, character: cat });
    assert.deepEqual((await t.ask('chats.who', { history, at: second })).map((/** @type {any} */ p) => [p.id, p.present, p.played]), [[bob, true, false], [cat, false, false]]);
});

test('a point holds values, notes and lorebooks from there on, and says where each was set', async () => {
    await lib.books.create('Places', { entries: {} });
    const { id: book } = /** @type {any} */ (await lib.books.find('Places'));
    const t = tab();
    await t.act('chats.start', only(bob));
    const { history } = t;
    const { messages: [first] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'One' }] });
    const { messages: [second] } = await t.act('messages.add', { history, after: first, messages: [{ text: 'Two' }] });
    await t.act('chats.hold', { history, at: first, set: { 'note:author': { text: 'Rain.' }, [`lorebook:${book}`]: true } });
    await t.act('chats.hold', { history, set: { 'note:author': { text: 'Snow.' } } });
    const held = async (/** @type {string} */ at, prefix = 'note:') => t.ask('chats.held', { history, at, prefix });
    assert.deepEqual(await held(first), [{ key: 'note:author', value: { text: 'Rain.' }, at: first }]);
    assert.deepEqual(await held(second), [{ key: 'note:author', value: { text: 'Snow.' }, at: second }]);
    assert.deepEqual(await held(second, 'lorebook:'), [{ key: `lorebook:${book}`, value: true, at: first }]);
    await t.act('chats.hold', { history, unset: [`lorebook:${book}`] });
    assert.deepEqual(await held(second, 'lorebook:'), []);
    await assert.rejects(t.act('chats.hold', { history, set: { [`present:${cat}`]: { order: 0 } } }), /joining and leaving/);
    await assert.rejects(t.act('chats.hold', { history, set: { 'lorebook:999999': true } }), /lorebook is gone/);
});

test('what a start holds changes in place until chats were begun there, and then on another start', async () => {
    const t = tab();
    await t.act('chats.start', { people: [{ character: bob }, { character: cat }] });
    const { history } = t;
    await t.act('chats.hold', { history, set: { scenario: 'A ship' } });
    assert.equal(t.history, history);
    await t.act('messages.add', { history, after: null, messages: [{ text: 'Ahoy' }] });
    await t.act('chats.open', { history, at: null });
    await t.act('chats.hold', { history, set: { scenario: 'A train' } });
    assert.notEqual(t.history, history);
    const scenario = async (/** @type {string} */ of) => (await t.ask('chats.held', { history: of, at: null, keys: ['scenario'] }))[0].value;
    assert.deepEqual([await scenario(history), await scenario(t.history)], ['A ship', 'A train']);
});

test('messages are written as anyone, and said to be someone else\'s', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages } = await t.act('messages.add', { history, after: null, messages: [
        { text: 'I am Ann', speaker: ann }, { as: 'character', speaker: bob, text: 'Not here, but speaking' }, { as: 'narrator', name: 'Voice', text: 'Night falls.' }, { as: 'comment', text: 'Remember this' },
    ] });
    const said = async () => (await t.line()).messages.slice(0, 4).reverse().map((/** @type {any} */ m) => [m.role, m.speaker, m.name, m.hidden]);
    assert.deepEqual(await said(), [['user', ann, 'Ann', false], ['assistant', bob, 'Bob', false], ['system', 'nobody', 'Voice', false], ['system', 'nobody', 'Note', true]]);
    await t.act('messages.speaker', { history, messages: [messages[1]], speaker: cat });
    assert.deepEqual((await said())[1], ['assistant', cat, 'Cat', false]);
    await assert.rejects(t.act('messages.add', { history, after: messages[3], messages: [{ as: 'character', speaker: '999999', text: 'x' }] }), /character is gone/);
});

test('a message sent twice with one key is stored once', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const send = { history: t.history, after: null, messages: [{ text: 'Only once', sendKey: crypto.randomUUID() }] };
    assert.deepEqual(await t.act('messages.add', send), await t.act('messages.add', send));
});

test('swipes, edits and inserted messages', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [a, b] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'swipe test' }, { as: 'character', speaker: cat, text: 'first' }] });
    const { message: other } = await t.act('messages.addSwipe', { history, beside: { message: b }, message: { as: 'character', speaker: cat, text: 'second' } });
    assert.deepEqual((await t.texts()).slice(-2), ['swipe test', 'second']);
    await t.act('messages.show', { history, to: { message: other }, side: 'before' });
    assert.deepEqual((await t.texts()).slice(-2), ['swipe test', 'first']);

    const { near: [{ before, after }] } = await t.ask('messages.near', { history, of: [{ message: b }] });
    assert.deepEqual([before, after].map(line => line.map((/** @type {any} */ m) => m.text)), [['second'], ['second']], 'the last is before the first');

    await t.act('messages.edit', { history, edits: [{ message: b, text: 'first, edited', hidden: true }] });
    const [edited] = (await t.line()).messages;
    assert.deepEqual([edited.text, edited.hidden, edited.index, edited.count], ['first, edited', true, 0, 2]);
    await assert.rejects(t.act('messages.edit', { history, edits: [{ message: b, text: 'second' }], finished: false }), /already says this/);
    const { merged } = await t.act('messages.edit', { history, edits: [{ message: b, text: 'second' }] });
    assert.deepEqual(merged, [{ message: b, into: { message: other } }]);

    await t.act('messages.add', { history, after: a, before: other, messages: [{ as: 'comment', text: 'between' }] });
    assert.deepEqual((await t.texts()).slice(-3), ['swipe test', 'between', 'second']);
});

test('deleted messages go to the recycle bin, and the tab stays in the chat', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: ids } = await t.act('messages.add', { history, after: null, messages: ['a', 'b', 'c', 'd'].map(text => ({ text: `delete ${text}` })) });
    const { binned } = await t.act('messages.delete', { history, message: ids[1], what: 'range', last: ids[2] });
    assert.ok(binned);
    assert.deepEqual(await t.texts(), ['delete a', 'delete d']);
    await t.act('messages.delete', { history, message: ids[0], what: 'below' });
    assert.deepEqual(await t.texts(), ['delete a']);
    await assert.rejects(t.act('messages.delete', { history, message: ids[1], what: 'swipe' }), /message is gone/);
});

test('a deletion is undone from its outcome, wherever in the line it was', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const texts = ['a', 'b', 'c', 'd'].map(text => `undo ${text}`);
    const { messages: ids } = await t.act('messages.add', { history, after: null, messages: texts.map(text => ({ text })) });
    const undo = (/** @type {any} */ { binned, cut }) => binPorts.undoMessages(
        { handle: 'u', directories }, t.session, v.parse(binActions['bin.undoMessages'], { history, binned, cut }));

    for (const [what, first, last, left] of /** @type {[string, number, number, string[] | null][]} */ ([
        ['range', 1, 2, ['undo a', 'undo d']],
        ['range', 0, 0, texts.slice(1)],
        ['range', 3, 3, texts.slice(0, 3)],
        ['everywhere', 1, 2, ['undo a', 'undo d']],
        ['swipe', 2, 2, texts.slice(0, 2)],
        ['swipes', 1, 1, texts.slice(0, 1)],
        ['below', 1, 1, texts.slice(0, 2)],
        ['line', 3, 3, null],
    ])) {
        const deleted = await t.act('messages.delete', { history, message: ids[first], what, last: ids[last] });
        const now = await t.texts();
        if (left) assert.deepEqual(now, left);
        else assert.ok(!now.includes(texts[0]), 'another line shows, if there is one');
        assert.equal(await undo(deleted), 'ok');
        await t.act('chats.open', { history, at: ids[3] });
        assert.deepEqual(await t.texts(), texts);
        assert.equal(await undo(deleted), 'gone');
    }
});

test('a long line is read in parts from its end', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: ids } = await t.act('messages.add', { history, after: null, messages: Array.from({ length: 70 }, (_, i) => ({ text: `part ${i}` })) });
    const part = await t.ask('messages.read', { history, at: ids[69], before: ids[40], limit: 2 });
    assert.deepEqual([part.messages.map((/** @type {any} */ m) => m.text), part.next], [['part 39', 'part 38'], ids[38]]);
});

test('sending takes what was sent out of the draft and leaves what was typed since', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [first] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'draft test' }] });
    const owner = { message: first };
    const typed = { owner, text: 'Go', changes: [{ from: 0, to: 0, insert: 'Go', deleted: '' }] };
    await t.act('chats.draft', { history, ...typed });
    await t.act('chats.draft', { history, owner, text: 'Go on', changes: [{ from: 2, to: 2, insert: ' on', deleted: '' }] });
    await t.act('messages.add', { history, after: first, draft: { ...typed, changes: [] }, messages: [{ text: 'Go' }] });
    const [message] = await chats.messageIds([first]);
    assert.equal(await chats.draftOf({ message }), ' on');
});

test('an unfinished edit shows in every tab and changes the message once finished', async () => {
    const [t, other] = [tab(), tab()];
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [message] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'one two three' }] });
    await other.act('chats.open', { history });
    const textNow = async () => (await t.line()).messages.find((/** @type {any} */ m) => m.message === message).text;
    const edited = (/** @type {number} */ from, /** @type {string} */ deleted, /** @type {string} */ insert) => [{ from, to: from + deleted.length, insert, deleted }];

    const of = { message };
    const typed = { history, of, text: 'ONE two three', changes: edited(0, 'one', 'ONE'), change: 'page/1' };
    assert.deepEqual(await t.act('messages.draftEdit', typed), { stored: 'ONE two three' });
    assert.equal(await textNow(), 'one two three');
    assert.deepEqual(await t.edits(), { history, edits: { [message]: 'ONE two three' }, includes: { [message]: 'page/1' } });
    assert.deepEqual((await other.edits()).edits, { [message]: 'ONE two three' });

    const apart = { history, of, text: 'one two THREE', changes: edited(8, 'three', 'THREE'), change: 'other/1' };
    assert.deepEqual(await other.act('messages.draftEdit', apart), { stored: 'ONE two THREE' });
    const clashing = { history, of, text: 'uno two three', changes: edited(0, 'one', 'uno'), change: 'other/2' };
    assert.deepEqual(await other.act('messages.draftEdit', clashing), { stale: 'ONE two THREE' });

    await other.act('messages.edit', { history, edits: [{ message, text: 'one 2 three' }] });
    await t.act('messages.finishEdit', { history, of });
    assert.equal(await textNow(), 'ONE 2 THREE');
    assert.deepEqual((await other.edits()).edits, {});
    await assert.rejects(t.act('messages.finishEdit', { history, of }), /finished or dropped/);

    await t.act('messages.draftEdit', { history, of, text: '', changes: edited(0, 'ONE 2 THREE', ''), change: 'page/2' });
    await assert.rejects(t.act('messages.finishEdit', { history, of }), /can’t be emptied/);
    assert.deepEqual((await t.edits()).edits, { [message]: '' });
    await t.act('messages.dropEdit', { history, of });
    assert.deepEqual((await t.edits()).edits, {});
    assert.equal(await textNow(), 'ONE 2 THREE');
});

test('bookmarks, lines, and the steps of a tab', async () => {
    const t = tab();
    await t.act('chats.start', only(bob));
    const { history } = t;
    const { messages: [a, b] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'lines test' }, { text: 'needle here' }] });
    const { bookmark, name } = await t.act('chats.bookmark', { history, message: a });
    assert.match(name, /^Bookmark/);
    await t.act('chats.renameBookmark', { history, bookmark, name: 'The start' });
    const { lines } = await t.ask('chats.lines', { history, bookmarksOnly: true, limit: 20 });
    assert.deepEqual(lines.map((/** @type {any} */ l) => [l.bookmark?.id, l.bookmark?.name, l.at]), [[bookmark, 'The start', a]]);
    await t.act('chats.deleteBookmark', { history, bookmark });
    await assert.rejects(t.act('chats.renameBookmark', { history, bookmark, name: 'x' }), /bookmark is gone/);

    await t.act('chats.open', { history, at: null });
    assert.equal((await t.line()).at, null);
    await t.act('chats.step', { back: true });
    assert.equal((await t.line()).at, b);
});

test('a chat has a name, a picture and tags, is listed with who was there, and can be deleted', async () => {
    const dee = await character('Dee');
    const t = tab();
    await t.act('chats.start', { people: [{ character: dee }, { character: ann }] });
    const { history } = t;
    await t.act('messages.add', { history, after: null, messages: [{ text: 'hello Dee' }] });
    await t.act('chats.describe', { history, name: 'Voyage', favorite: true });
    const info = async () => t.ask('chats.info', { histories: [history], fields: ['name', 'picture', 'favorite', 'tags', 'present'] });
    const { [history]: known } = await info();
    assert.deepEqual([known.name, known.picture, known.favorite, known.tags, known.present.map((/** @type {any} */ p) => p.name)], ['Voyage', null, true, [], ['Dee', 'Ann']]);
    await t.act('chats.describe', { history, name: null });
    assert.equal((await info())[history].name, null);

    const { chats: of, next } = await t.ask('chats.of', { character: dee, limit: 10 });
    assert.deepEqual([of.map((/** @type {any} */ c) => [c.history, c.played]), next], [[[history, false]], null]);

    await t.act('chats.delete', { history });
    assert.deepEqual(deleted, [history]);
    assert.deepEqual(await info(), {});
    await assert.rejects(t.act('chats.open', { history }), /chat is gone/);
});

test('an entry\'s timed effect starts and ends on request', async () => {
    await lib.books.create('Moods', { entries: { 0: { uid: 0, key: ['rain'], comment: 'Rain', content: 'Wet.', sticky: 3 } } });
    const book = /** @type {any} */ (await lib.books.find('Moods'));
    const [{ entity: { id: entry } }] = await lib.books.listed(book.id);
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [first] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'effects test' }] });
    const effect = { history, entry: String(entry), effect: 'sticky' };
    await t.act('chats.timedEffect', { ...effect, active: true });
    const held = async () => t.ask('chats.held', { history, at: first, prefix: 'timed:' });
    assert.deepEqual((await held()).map((/** @type {any} */ e) => [e.key, e.value.end - e.value.start]), [[`timed:sticky:${entry}`, 3]]);
    await t.act('chats.timedEffect', { ...effect, active: false });
    assert.deepEqual(await held(), []);
    await assert.rejects(t.act('chats.timedEffect', { ...effect, effect: 'cooldown', active: true }), /has no cooldown/);
});
