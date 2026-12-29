import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import * as v from 'valibot';
import { actions as binActions } from '@st/bin/protocol';
import { chatsFeature } from '@st/chats/server';
import { BOX_VIEW, CARD_STYLES_VIEW, CHANGES_VIEW, EDITS_VIEW, MESSAGES_VIEW, actions, queries } from '@st/chats/protocol';
import { emptyUser } from '../tests/converted-user.fixture.js';
import { chatChanges } from './chats-changes.js';
import { chatReads } from './chats-reads.js';
import { applyGreetingsModelToCard } from './greeting-list.js';
import { binPorts } from './library-ports.js';
import { recentHistoryPorts } from './recent-history-ports.js';
import { openSettingsDocument } from './settings-document.js';
import { listHere, pointOfSession, writePlace } from './settings-places.js';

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
        /** @param {keyof typeof actions} type @param {object} payload @param {import('@st/server-ui').Upload | null} [upload] */
        async act(type, payload = {}, upload = null) {
            // The tab's own context, which `shows` changes.
            context.upload = upload;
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
        cardStyles: async () => /** @type {any} */ (await /** @type {any} */ (feature.views[CARD_STYLES_VIEW])(context)),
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
    const gil = await character('Gus', ['Gil here.', 'Gil again.']);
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
    await t.act('messages.finishEdit', { history, of, card: false });
    const edited = await shown();
    assert.ok(edited.message);
    assert.deepEqual([edited.text, edited.count], ['Hi there.', 2]);
    const later = tab();
    await later.act('chats.start', only(gil));
    assert.deepEqual(await later.texts(), ['Hi there.']);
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

test('an edit of what still is the card\'s greeting asks whether the card\'s changes too', async () => {
    const hal = await character('Hob', ['Hal here.', 'Hal again.']);
    const [t, other] = [tab(), tab()];
    await t.act('chats.start', only(hal));
    await other.act('chats.start', only(hal));
    const { history } = t;
    const [{ greeting }] = (await t.line()).messages;
    const cards = async () => (await lib.greetingModel(BigInt(hal))).greetings.map((/** @type {any} */ g) => g.text);
    const first = async (/** @type {ReturnType<typeof tab>} */ of = t) => {
        const { message, text } = (await of.line()).messages.at(-1);
        return [message, text];
    };
    const typed = (/** @type {any} */ of, /** @type {string} */ from, /** @type {string} */ text) =>
        t.act('messages.draftEdit', { history, of, text, changes: [{ from: 0, to: from.length, insert: text, deleted: from }], change: 'page/1' });
    const asked = { others: 0, done: false, greeting: true };

    // Nothing is written under it: the history stores nothing.
    await typed({ greeting }, 'Hal here.', 'Hal now.');
    assert.deepEqual(await t.act('messages.finishEdit', { history, of: { greeting } }), asked);
    assert.deepEqual([await first(), await cards()], [[null, 'Hal here.'], ['Hal here.', 'Hal again.']], 'nothing changes until it is said');
    assert.deepEqual(Object.values((await t.edits()).edits), ['Hal now.']);
    assert.equal((await t.act('messages.finishEdit', { history, of: { greeting }, card: true })).done, true);
    assert.deepEqual([await first(), await first(other), await cards()], [[null, 'Hal now.'], [null, 'Hal now.'], ['Hal now.', 'Hal again.']]);
    assert.deepEqual((await t.edits()).edits, {});
    await assert.rejects(t.act('messages.greetingText', { history, of: { greeting }, text: 'Hal again.' }), /another greeting/);
    await t.act('messages.greetingText', { history, of: { greeting }, text: 'Hal here.' });
    assert.deepEqual([await first(), await cards()], [[null, 'Hal here.'], ['Hal here.', 'Hal again.']]);

    // Written under, with the card's text still: the message changes with the card.
    const { greeting: message } = await t.act('messages.add', { history, after: null, greeting, messages: [{ text: 'Hi.' }] });
    const of = { message };
    await typed(of, 'Hal here.', 'Hal now.');
    assert.deepEqual(await t.act('messages.finishEdit', { history, of }), asked);
    // Another line goes through it, so which lines it is for is asked before anything changes.
    assert.deepEqual(await other.act('messages.finishEdit', { history, of, card: true }), { others: 1, done: false });
    assert.deepEqual([await first(other), await cards()], [[message, 'Hal here.'], ['Hal here.', 'Hal again.']]);
    assert.equal((await other.act('messages.finishEdit', { history, of, card: true, how: 'inPlace' })).done, true);
    assert.deepEqual([await first(), await first(other), await cards()], [[message, 'Hal now.'], [message, 'Hal now.'], ['Hal now.', 'Hal again.']]);
    assert.equal((await t.line()).messages.at(-1).count, 2, 'it stays in the greeting\'s place');

    // Still the card's, so it is asked again, and can be taken back.
    await typed(of, 'Hal now.', 'Hal later.');
    assert.deepEqual(await t.act('messages.finishEdit', { history, of }), asked);
    await t.act('messages.dropEdit', { history, of });
    await t.act('messages.greetingText', { history, of, text: 'Hal here.', how: 'inPlace' });
    assert.deepEqual([await first(), await cards()], [[message, 'Hal here.'], ['Hal here.', 'Hal again.']]);

    // Only here: the card keeps its own, and the message is no longer its greeting.
    await typed(of, 'Hal here.', 'Only here.');
    assert.equal((await t.act('messages.finishEdit', { history, of, card: false, how: 'inPlace' })).done, true);
    assert.deepEqual([await first(), await cards()], [[message, 'Only here.'], ['Hal here.', 'Hal again.']]);
    await typed(of, 'Only here.', 'Here.');
    await assert.rejects(t.act('messages.finishEdit', { history, of, card: true, how: 'inPlace' }), /no longer the character/);
    assert.equal((await t.act('messages.finishEdit', { history, of, how: 'inPlace' })).done, true);
    await assert.rejects(t.act('messages.greetingText', { history, of, text: 'Hal.', how: 'inPlace' }), /no longer the character/);
});

test('an edit finished as a new branch leaves the message and what follows it, and the line ends at the new one', async () => {
    const hod = await character('Hod', ['Hod here.']);
    const [t, other] = [tab(), tab()];
    await t.act('chats.start', only(hod));
    const { history } = t;
    const texts = async (/** @type {ReturnType<typeof tab>} */ of = t) => (await of.line()).messages.map((/** @type {any} */ m) => m.text).reverse();
    const cards = async () => (await lib.greetingModel(BigInt(hod))).greetings.map((/** @type {any} */ g) => g.text);
    let typings = 0;
    const branch = async (/** @type {any} */ of, /** @type {string} */ from, /** @type {string} */ text) => {
        await t.act('messages.draftEdit', { history, of, text, changes: [{ from: 0, to: from.length, insert: text, deleted: from }], change: `page/${++typings}` });
        const changed = await t.act('messages.finishEdit', { history, of, branch: true });
        assert.deepEqual([changed.done, (await t.edits()).edits], [true, {}]);
    };

    // A greeting nothing is written under: a message beside it, and the card isn't asked about.
    const [{ greeting }] = (await t.line()).messages;
    await branch({ greeting }, 'Hod here.', 'Hod, anew.');
    const [first] = (await t.line()).messages;
    assert.deepEqual([await texts(), first.count, await cards()], [['Hod, anew.'], 2, ['Hod here.']]);

    // In the middle of a line.
    const { messages: [a, b, c] } = await t.act('messages.add', { history, after: first.message, messages: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] });
    await branch({ message: b }, 'b', 'B');
    const [end] = (await t.line()).messages;
    assert.deepEqual([await texts(), end.index, end.count], [['Hod, anew.', 'a', 'B'], 1, 2]);
    await t.act('chats.open', { history, at: c });
    assert.deepEqual(await texts(), ['Hod, anew.', 'a', 'b', 'c'], 'the line it was on is as it was');

    // At the end of one, it is another swipe.
    await branch({ message: c }, 'c', 'C');
    assert.deepEqual([await texts(), (await t.line()).messages[0].count], [['Hod, anew.', 'a', 'b', 'C'], 2]);
    await t.act('messages.show', { history, to: { message: c } });
    assert.deepEqual(await texts(), ['Hod, anew.', 'a', 'b', 'c']);

    // Where other lines go through the message, nothing is asked, as none of them changes.
    await other.act('chats.open', { history, at: b });
    await other.act('messages.add', { history, after: b, messages: [{ text: 'elsewhere' }] });
    await branch({ message: a }, 'a', 'A');
    assert.deepEqual([await texts(), await texts(other)], [['Hod, anew.', 'A'], ['Hod, anew.', 'a', 'b', 'elsewhere']]);
    await t.act('chats.open', { history, at: c });
    assert.deepEqual(await texts(), ['Hod, anew.', 'a', 'b', 'c']);

    // A first message that still is the card's greeting.
    await t.act('messages.show', { history, to: { greeting } });
    const { greeting: stored } = await t.act('messages.add', { history, after: null, greeting, messages: [{ text: 'Hi.' }] });
    await branch({ message: stored }, 'Hod here.', 'Hod, later.');
    assert.deepEqual([await texts(), await cards()], [['Hod, later.'], ['Hod here.']]);
    await t.act('messages.show', { history, to: { message: stored } });
    assert.deepEqual(await texts(), ['Hod here.', 'Hi.']);
});

test('a change to a greeting for one line alone leaves the greeting the others start with', async () => {
    const eve = await character('Eve', ['Eve here.']);
    const [first, t] = [tab(), tab()];
    await first.act('chats.start', only(eve));
    const { history } = first;
    const [{ greeting }] = (await first.line()).messages;
    const { greeting: message } = await first.act('messages.add', { history, after: null, greeting, messages: [{ text: 'Hi.' }] });
    /** What a tab that starts there gets. */
    const started = async () => {
        const other = tab();
        await other.act('chats.start', only(eve));
        const [shown] = (await other.line()).messages;
        return [shown.message, shown.text];
    };
    const again = () => t.act('chats.start', only(eve));
    const beside = { history, how: 'beside' };

    for (const [what, change, says] of /** @type {const} */ ([
        ['its text', () => t.act('messages.edit', { ...beside, edits: [{ message, text: 'Eve, here.' }] }), ['Eve, here.']],
        ['who says it', () => t.act('messages.speaker', { ...beside, messages: [message], speaker: ann }), ['Eve here.']],
        ['what it holds', () => t.act('chats.hold', { ...beside, at: message, set: { scenario: 'A train' } }), ['Eve here.']],
        ['a message before it', () => t.act('messages.add', { ...beside, after: null, before: message, messages: [{ text: 'Once.' }] }), ['Once.', 'Eve here.']],
    ])) {
        await again();
        assert.equal((await change()).done, true, what);
        assert.deepEqual(await t.texts(), says, what);
        assert.notEqual((await t.line()).messages[0].message, message, what);
        assert.deepEqual(await started(), [message, 'Eve here.'], what);
        assert.deepEqual(await first.texts(), ['Eve here.', 'Hi.'], what);
    }
    await again();
    await assert.rejects(t.act('messages.delete', { ...beside, message, what: 'range' }), /always shows one/);
    await assert.rejects(t.act('messages.delete', { ...beside, message, what: 'swipe' }), /always shows one/);
    assert.deepEqual(await started(), [message, 'Eve here.']);

    await t.act('messages.edit', { history, how: 'inPlace', edits: [{ message, text: 'Eve again.' }] });
    await t.act('messages.edit', { ...beside, edits: [{ message, text: 'Eve alone.' }] });
    assert.deepEqual([await t.texts(), await started()], [['Eve alone.'], [message, 'Eve again.']], 'one that was edited in place');
    await again();
    await t.act('chats.hold', { ...beside, at: message, set: { scenario: 'A boat' } });
    assert.deepEqual([await t.texts(), await started()], [['Eve again.'], [message, 'Eve again.']], 'a copy of one');
    await again();
    await t.act('messages.delete', { history, message, last: message, how: 'inPlace', what: 'range' });
    assert.deepEqual(await first.texts(), ['Hi.'], 'deleted from every line');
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

test('a file is stored in one go, as text or as a picture, and waits where the tab is if it is to', async () => {
    const t = tab();
    await t.act('chats.start', only(await character('Mia')));
    const { history } = t;
    const attach = (/** @type {string} */ name, /** @type {string} */ type, /** @type {boolean} */ waits, content = `in ${name}`) => {
        const at = path.join(directories.root, `upload-${crypto.randomUUID()}`);
        fs.writeFileSync(at, content, 'latin1');
        return t.act('chats.attach', { history, waits }, { path: at, name, type, size: fs.statSync(at).size });
    };
    const read = (/** @type {{ entry: { url: string } }} */ { entry }) => fs.readFileSync(path.join(directories.root, entry.url), 'utf8');
    const notes = await attach('notes.md', 'text/plain', true);
    assert.deepEqual([notes.list, notes.entry.name, notes.entry.size, read(notes)], ['files', 'notes.md', 11, 'in notes.md']);
    const clip = await attach('clip.mp4', 'video/mp4', false);
    assert.deepEqual([clip.list, clip.entry.type, clip.entry.title, read(clip)], ['media', 'video', 'clip.mp4', 'in clip.mp4']);
    assert.deepEqual((await t.box()).files, [notes], 'only what is to wait does');
    await assert.rejects(attach('page.html', 'image/svg+xml', true), /can't be shown/);
    await assert.rejects(attach('broken.png', 'image/png', true, '\x89PNG\r\n\x1a\n\0\0\0\x02IHDRxx\0\0\0\0'), /can't be read/);
});

test('what the states of a line change is told in order, without what changes nothing', async () => {
    const t = tab();
    const ida = await character('Ida');
    await t.act('chats.start', only(ida));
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
    await t.act('chats.join', { history, at: two, character: bob, muted: true });
    await t.act('chats.leave', { history, at: three, character: bob });
    const changes = [
        { at: null, key: 'note:a', value: { text: 'Rain' } },
        { at: two, key: 'note:a', value: { text: 'Snow' } },
        { at: three, key: 'note:a' },
        { at: two, key: `present:${bob}`, value: { order: 1, muted: true } },
        { at: three, key: `present:${bob}` },
        { at: null, key: `present:${ida}`, value: { order: 0 } },
    ];
    const byKey = (/** @type {{ key: string }[]} */ all) => all.toSorted((a, b) => a.key.localeCompare(b.key));
    const told = await t.changes();
    assert.deepEqual(byKey(told.changes), byKey(changes));
    assert.deepEqual(told.about, {
        [`present:${ida}`]: { name: 'Ida', isGone: false },
        [`present:${bob}`]: { name: 'Bob', isGone: false },
    });
    await said(one, 'Something else');
    const atStart = changes.filter(({ at }) => at === null);
    assert.deepEqual(byKey((await t.changes()).changes), byKey(atStart), 'only those of the line shown');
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

test('who joins at a start joins only the tab that asked', async () => {
    const eli = await character('Eli');
    const [t, other] = [tab(), tab()];
    await t.act('chats.start', only(eli));
    await other.act('chats.start', only(eli));
    await t.act('chats.join', { history: t.history, character: bob });
    const names = async (/** @type {ReturnType<typeof tab>} */ of) =>
        (await of.line()).present.map((/** @type {any} */ p) => p.name);
    assert.deepEqual([await names(t), await names(other)], [['Eli', 'Bob'], ['Eli']]);
});

/** A tab that began with `id`, and wrote `text`. */
async function begun(/** @type {string} */ id, /** @type {string} */ text) {
    const t = tab();
    await t.act('chats.start', only(id));
    const {
        messages: [message],
    } = await t.act('messages.add', { history: t.history, after: null, messages: [{ text }] });
    return { t, message };
}

const recent = async () => {
    const context = /** @type {any} */ ({ user: { handle: 'u', directories }, chat: null });
    return /** @type {any} */ (await recentHistoryPorts.entries(context, { of: 'all', search: '', character: null }, null, 100)).entries;
};

test('a setting or note given to a start others began from is only for the line one is on, unless it is said to be for all', async () => {
    const gil = await character('Gil');
    const { t: older } = await begun(gil, 'older');
    const { t } = await begun(gil, 'newer');
    const { history } = t;
    assert.equal(older.history, history);
    const scenario = async (/** @type {ReturnType<typeof tab>} */ of) =>
        (await of.ask('chats.held', { history: of.history, at: null, keys: ['scenario'] }))[0]?.value ?? null;

    assert.deepEqual(await t.act('chats.hold', { history, at: null, set: { scenario: 'A train' } }), {
        done: false,
        others: 1,
        history,
    });
    assert.deepEqual([await scenario(older), await scenario(t)], [null, null]);

    const beside = await t.act('chats.hold', { history, at: null, set: { scenario: 'A train' }, how: 'beside' });
    assert.deepEqual([beside.done, beside.others, beside.history], [true, 1, t.history]);
    assert.notEqual(t.history, history);
    assert.deepEqual([await scenario(older), await scenario(t)], [null, 'A train']);
    assert.deepEqual([(await older.texts()).at(-1), (await t.texts()).at(-1)], ['older', 'newer']);

    const point = await pointOfSession(chats, t.session);
    await writePlace(
        store,
        { level: 'here', id: t.history },
        { put: [], set: { backgroundName: 'x' }, delete: [] },
        { actor: { user: 'u', session: t.session }, point },
    );
    assert.deepEqual(await listHere(chats, /** @type {any} */ (await pointOfSession(chats, older.session))), []);

    const { t: another } = await begun(gil, 'another');
    assert.equal(another.history, history, 'the plain start is still there');
    await another.act('chats.hold', { history, at: null, set: { scenario: 'A ship' }, how: 'inPlace' });
    assert.deepEqual(
        [await scenario(older), await scenario(another), await scenario(t)],
        ['A ship', 'A ship', 'A train'],
    );
});

test('what a message holds is changed for all that follows, or beside it for one line', async () => {
    const hal = await character('Hana');
    const { t, message } = await begun(hal, 'shared');
    const { history } = t;
    const other = tab();
    const {
        messages: [left],
    } = await t.act('messages.add', { history, after: message, messages: [{ text: 'left' }] });
    await other.act('chats.open', { history, at: message });
    const {
        messages: [right],
    } = await other.act('messages.add', { history, after: message, messages: [{ text: 'right' }] });
    const names = async (/** @type {string} */ at) =>
        (await t.ask('chats.present', { history, at })).map((/** @type {any} */ p) => p.name);

    assert.equal((await t.act('chats.join', { history, at: message, character: bob })).done, false);
    await t.act('chats.join', { history, at: message, character: bob, how: 'beside' });
    assert.deepEqual([await names((await t.line()).at), await names(right)], [['Hana', 'Bob'], ['Hana']]);
    assert.deepEqual((await t.texts()).slice(-2), ['shared', 'left']);

    await other.act('chats.join', { history, at: message, character: cat, how: 'inPlace' });
    assert.deepEqual(await names(right), ['Hana', 'Cat']);
    assert.ok(left);
});

test('a name belongs to one state, and a named start isn\'t taken for a plain one', async () => {
    const ida = await character('Ines');
    const { t: first } = await begun(ida, 'first');
    const { t: second, message } = await begun(ida, 'second');
    const { history } = first;
    await second.act('states.describe', { history, at: message, name: 'Beach', favorite: true });
    const named = async () =>
        new Map(
            (await recent())
                .filter((/** @type {any} */ e) => e.chat.people[0]?.name === 'Ines')
                .map((/** @type {any} */ e) => [e.message.text, e.chat.name]),
        );
    const states = async (/** @type {(string | null)[]} */ ...at) =>
        (
            await first.ask('states.info', {
                states: at.map((one) => ({ history, at: one })),
                fields: ['name', 'favorite', 'tags', 'present'],
            })
        ).map((/** @type {any} */ s) => [s.name, s.favorite, s.tags, s.present.length]);
    assert.deepEqual(await states(message, null), [
        ['Beach', true, [], 1],
        [null, false, [], 1],
    ]);
    const {
        messages: [below],
    } = await second.act('messages.add', { history, after: message, messages: [{ text: 'below the beach' }] });
    assert.deepEqual(await states(below), [[null, false, [], 1]]);
    assert.equal((await named()).get('below the beach'), 'Beach', 'lists say what a line goes under');

    await second.act('states.describe', { history, at: null, name: 'Trip', how: 'beside' });
    const trip = second.history;
    assert.notEqual(trip, history);
    assert.equal((await begun(ida, 'third')).t.history, history);
    await first.act('states.describe', { history, at: null, name: 'Trip', how: 'beside' });
    assert.equal(first.history, trip, 'one that is the same is found again');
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
    await assert.rejects(t.act('chats.hold', { history, set: { 'lorebook:999999': true } }), /world is gone/);
});

test('a start with a note or unsent text is listed, and is where going to the character leads', async () => {
    const jo = await character('Jo');
    const t = tab();
    await t.act('chats.start', only(jo));
    await t.act('chats.hold', { history: t.history, set: { 'note:1': { text: 'n' } } });
    await t.act('chats.draft', {
        history: t.history,
        owner: { root: true },
        text: 'long text',
        changes: [{ from: 0, to: 0, insert: 'long text', deleted: '' }],
    });
    const { states } = await t.ask('states.of', { character: jo, limit: 1 });
    assert.deepEqual(
        states.map((/** @type {any} */ s) => [s.history, s.at]),
        [[t.history, null]],
    );
    assert.ok(
        (await recent()).some((/** @type {any} */ e) => e.chat.history === t.history && e.message.nodeId === null),
    );
});

test('going to a character leads to the last line with only them, else to the last one', async () => {
    const [ivy, max] = [await character('Ivy'), await character('Moe')];
    const t = tab();
    const said = async (/** @type {string | null} */ after, /** @type {string} */ text) =>
        (await t.act('messages.add', { history: t.history, after, messages: [{ text }] })).messages[0];
    const last = async (/** @type {string} */ of) => (await t.ask('states.last', { character: of }))?.at;
    assert.equal(await last(ivy), undefined);
    await t.act('chats.start', { people: [{ character: ivy }, { character: max }] });
    const both = await said(null, 'Hello both');
    assert.equal(await last(ivy), both);
    await t.act('chats.start', only(ivy));
    const first = await said(null, 'Only you');
    const alone = await said(first, 'Still');
    await said(first, 'Another way');
    const joined = await said(first, 'And now Max');
    await t.act('chats.join', { history: t.history, at: joined, character: max });
    await said(joined, 'Hello');
    assert.notEqual(await last(ivy), alone);
    assert.equal((await t.ask('chats.present', { history: t.history, at: await last(ivy) })).length, 1);
    assert.equal(await last(max), (await t.ask('states.of', { character: max, limit: 1 })).states[0].at);
});

test('lists have the ends, grouped by where they split, wherever tabs are, and agree', async () => {
    const kim = await character('Kim');
    const { t, message } = await begun(kim, 'split here');
    const { history } = t;
    const add = async (/** @type {string} */ after, /** @type {string} */ text) =>
        (await t.act('messages.add', { history, after, messages: [{ text }] })).messages[0];
    const one = await add(message, 'one');
    const middle = await add(one, 'one, on');
    const end = await add(middle, 'one, end');
    await t.act('chats.open', { history, at: message });
    const two = await add(message, 'two');
    const { bookmark } = await t.act('chats.bookmark', { history, message: middle, name: 'mark' });
    await tab().act('chats.open', { history, at: one });

    const ofCharacter = async () =>
        (await t.ask('states.of', { character: kim, limit: 50 })).states.map((/** @type {any} */ s) => [
            s.at,
            s.others,
            s.split?.message,
        ]);
    const ofAll = async () =>
        (await recent())
            .filter((/** @type {any} */ e) => e.chat.history === history)
            .map((/** @type {any} */ e) => [e.message.nodeId, e.others]);
    assert.deepEqual(await ofCharacter(), [[two, 1, message]]);
    assert.deepEqual(await ofAll(), [[two, 1]]);
    const all = await t.ask('chats.lines', { history, limit: 20 });
    assert.deepEqual(
        all.lines.map((/** @type {any} */ l) => l.at),
        [two],
    );
    const marks = await t.ask('chats.lines', { history, bookmarksOnly: true, limit: 20 });
    assert.deepEqual(
        marks.lines.map((/** @type {any} */ l) => [l.at, l.bookmarks]),
        [[middle, [{ id: bookmark, name: 'mark' }]]],
    );
    assert.ok(end);
});

test('the search is of the line one is on, or of everything', async () => {
    const lea = await character('Lea');
    const { t: a, message: inA } = await begun(lea, 'pelican one');
    const { message: inB } = await begun(lea, 'pelican two');
    const { message: elsewhere } = await begun(cat, 'pelican three');
    const found = async (/** @type {object} */ where) =>
        new Set(
            (await a.ask('chats.lines', { ...where, search: 'pelican', limit: 20 })).lines.map(
                (/** @type {any} */ l) => l.at,
            ),
        );
    assert.deepEqual(await found({ history: a.history, line: inA }), new Set([inA]));
    assert.deepEqual(await found({ history: a.history }), new Set([inA, inB]));
    assert.deepEqual(await found({}), new Set([inA, inB, elsewhere]));
});

test('a bookmark that follows goes along with what is added at the end of its line, the others stay', async () => {
    const { t, message } = await begun(await character('Max'), 'marked');
    const { history } = t;
    const { bookmark: follows } = await t.act('chats.bookmark', { history, message, name: 'Same', follow: true });
    const { bookmark: stays } = await t.act('chats.bookmark', { history, message, name: 'Same' });
    const {
        messages: [next],
    } = await t.act('messages.add', { history, after: message, messages: [{ text: 'next' }] });
    const where = async () => {
        const { lines } = await t.ask('chats.lines', { history, bookmarksOnly: true, limit: 20 });
        return Object.fromEntries(
            lines.flatMap((/** @type {any} */ l) => l.bookmarks.map((/** @type {any} */ b) => [b.id, l.at])),
        );
    };
    assert.deepEqual(await where(), { [follows]: next, [stays]: message });
    await t.act('chats.open', { history, at: message });
    await t.act('messages.add', { history, after: message, messages: [{ text: 'another line' }] });
    assert.deepEqual(await where(), { [follows]: next, [stays]: message });

    await t.act('chats.open', { history, at: next });
    const { message: other } = await t.act('messages.addSwipe', { history, beside: { message: next }, message: { text: 'instead' } });
    assert.deepEqual(await where(), { [follows]: other, [stays]: message });
    await t.act('messages.show', { history, to: { message: next } });
    assert.deepEqual(await where(), { [follows]: next, [stays]: message });
});

test('a message is put before the first one like before any other', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [first, second] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'first' }, { text: 'second' }] });
    const texts = async () => (await t.line()).messages.map((/** @type {any} */ m) => m.text).reverse();
    const put = (/** @type {string} */ text, /** @type {object} */ how = {}) =>
        t.act('messages.add', { history, after: null, before: first, messages: [{ text }], ...how });
    await put('zeroth');
    assert.deepEqual(await texts(), ['zeroth', 'first', 'second']);

    const other = tab();
    await other.act('chats.open', { history, at: first });
    await other.act('messages.add', { history, after: first, messages: [{ text: 'elsewhere' }] });
    const { messages: [zeroth] } = await t.line().then((/** @type {any} */ line) => ({ messages: line.messages.map((/** @type {any} */ m) => m.message).reverse() }));
    const before = { history, after: null, before: zeroth, messages: [{ text: 'earliest' }] };
    assert.deepEqual(await t.act('messages.add', before), { others: 1, done: false });
    assert.equal((await t.act('messages.add', { ...before, how: 'beside' })).done, true);
    assert.deepEqual(await texts(), ['earliest', 'zeroth', 'first', 'second']);
    await t.act('chats.open', { history, at: second });
    assert.deepEqual((await other.line()).messages.map((/** @type {any} */ m) => m.text).reverse(), ['zeroth', 'first', 'elsewhere']);
});

test('what is attached is refused for one line alone, not dropped, unless the text changes too', async () => {
    const t = tab();
    await t.act('chats.start', only(cat));
    const { history } = t;
    const { messages: [first] } = await t.act('messages.add', { history, after: null, messages: [{ text: 'a letter' }, { text: 'here' }] });
    const other = tab();
    await other.act('chats.open', { history, at: first });
    await other.act('messages.add', { history, after: first, messages: [{ text: 'elsewhere' }] });
    const media = [{ type: 'image', url: '/user/images/letter.png' }];
    const edit = (/** @type {object} */ changes, /** @type {string} */ how) => t.act('messages.edit', { history, edits: [{ message: first, extra: { media }, ...changes }], how });
    await assert.rejects(edit({}, 'beside'), /in all of them/);
    const attached = async (/** @type {any} */ from) => (await from.line()).messages[1].extra.media ?? null;
    assert.equal((await edit({ text: 'a wet letter' }, 'beside')).done, true);
    assert.deepEqual([await attached(t), await attached(other)], [media, null]);
});

test('messages are written as anyone,and said to be someone else\'s', async () => {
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

    for (const [what, first, last, left, how] of /** @type {[string, number, number, string[] | null, string?][]} */ ([
        ['range', 1, 2, ['undo a', 'undo d']],
        ['range', 0, 0, texts.slice(1)],
        ['range', 3, 3, texts.slice(0, 3)],
        ['range', 1, 2, ['undo a', 'undo d'], 'beside'],
        ['swipe', 2, 2, texts.slice(0, 2)],
        ['swipes', 1, 1, texts.slice(0, 1)],
        ['below', 1, 1, texts.slice(0, 2)],
        ['line', 3, 3, null],
    ])) {
        const deleted = await t.act('messages.delete', { history, message: ids[first], what, last: ids[last], how });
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
    await t.act('chats.changeBookmark', { history, bookmark, name: 'The start' });
    const { lines } = await t.ask('chats.lines', { history, bookmarksOnly: true, limit: 20 });
    assert.deepEqual(
        lines.map((/** @type {any} */ l) => [l.bookmarks, l.at]),
        [[[{ id: bookmark, name: 'The start' }], a]],
    );
    const marked = async () => (await t.line()).messages.map((/** @type {any} */ m) => [m.message, m.bookmarks]);
    assert.deepEqual(await marked(), [[b, []], [a, [{ id: bookmark, name: 'The start' }]]], 'a message says which bookmarks are at it');
    assert.deepEqual(await t.act('chats.deleteBookmark', { history, bookmark, onlyBare: true }), { message: a, name: 'The start', follow: false });
    await assert.rejects(t.act('chats.changeBookmark', { history, bookmark, name: 'x' }), /bookmark is gone/);
    assert.deepEqual(await marked(), [[b, []], [a, []]]);

    // One that holds settings goes only when that isn't asked about.
    const { bookmark: holding } = await t.act('chats.bookmark', { history, message: a, name: 'Held', follow: true });
    await writePlace(store, { level: 'bookmarks', id: `bookmark:${holding}` }, { set: { temp: 0.4 } }, { actor: null, point: { tree: BigInt(history), at: null } });
    await assert.rejects(t.act('chats.deleteBookmark', { history, bookmark: holding, onlyBare: true }), /has settings or a name look/);
    assert.deepEqual(await marked(), [[b, []], [a, [{ id: holding, name: 'Held' }]]]);
    assert.deepEqual(await t.act('chats.deleteBookmark', { history, bookmark: holding }), { message: a, name: 'Held', follow: true });

    await t.act('chats.open', { history, at: null });
    assert.equal((await t.line()).at, null);
    await t.act('chats.step', { back: true });
    assert.equal((await t.line()).at, b);
});

test('a start is deleted with all that follows it when that is asked for', async () => {
    const { t, message } = await begun(await character('Dee'), 'hello Dee');
    const { history } = t;
    await t.act('messages.delete', { history, message: null, what: 'swipe', how: 'inPlace' });
    assert.deepEqual(deleted, [history]);
    assert.deepEqual(
        await t.ask('states.info', {
            states: [
                { history, at: null },
                { history, at: message },
            ],
            fields: ['name'],
        }),
        [null, null],
    );
    await assert.rejects(t.act('chats.open', { history }), /is gone/);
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

test('the styles of those present apply once the user allows them', async () => {
    const styled = async (/** @type {string} */ name, notes = `<style>.${name} { color: red; }</style>`) => {
        const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name, creator_notes: notes, extensions: {} } };
        return { id: String((await lib.writeCard({ avatar: `${name}.png` }, JSON.stringify(card))).id), avatar: `${name}.png`, notes };
    };
    const [eve, fay, gus] = [await styled('StyledEve'), await styled('StyledFay'), await styled('StyledGus', 'Plain notes.')];
    const t = tab();
    await t.act('chats.start', { people: [eve, fay, gus].map(({ id }) => ({ character: id })) });
    assert.deepEqual(await t.cardStyles(), { css: '' }, 'nobody was allowed');
    for (const { id } of [eve, gus]) await lib.setAllowGlobalStyles(BigInt(id), true);
    assert.match((await t.cardStyles()).css, /^[^{}]+{[^{}]*}$/, 'only hers');
    await lib.setAllowGlobalStyles(BigInt(eve.id), false);
    assert.deepEqual(await t.cardStyles(), { css: '' });
});

test('what a card\'s styles load from other sites goes by the tab\'s own setting, and by the choice for the character first', async () => {
    const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'StyledHal', creator_notes: '<style>.hal { background: url(https://elsewhere.example/a.png); color: red; }</style>', extensions: {} } };
    const { id } = await lib.writeCard({ avatar: 'StyledHal.png' }, JSON.stringify(card));
    await lib.setAllowGlobalStyles(id, true);
    const t = tab();
    const other = tab();
    for (const each of [t, other]) await each.act('chats.start', only(String(id)));
    const loads = async (/** @type {typeof t} */ of) => (await of.cardStyles()).css.includes('elsewhere.example');
    const state = (/** @type {typeof t} */ of, /** @type {Record<string, unknown>} */ set) => writePlace(store, { level: 'tab', id: of.session }, { set }, { actor: null });
    for (const forbids of [false, true]) {
        await state(t, { forbid_external_media: forbids });
        await state(other, { forbid_external_media: !forbids });
        assert.deepEqual([await loads(t), await loads(other)], [!forbids, forbids]);
    }
    await state(t, { external_media_allowed_overrides: ['StyledHal.png'] });
    assert.equal(await loads(t), true);
    await state(t, { forbid_external_media: false, external_media_forbidden_overrides: ['StyledHal.png'] });
    assert.equal(await loads(t), false);
    assert.match((await t.cardStyles()).css, /color: red/);
});

test('a greeting of the card is shown by the message that stands for it, with its line, else as it is', async () => {
    const fay = await character('Fay', ['Fay here.', 'Fay again.']);
    const [first, t, bobs] = [tab(), tab(), tab()];
    await first.act('chats.start', only(fay));
    const { history } = first;
    const [{ greeting }] = (await first.line()).messages;
    const { greeting: stored } = await first.act('messages.add', { history, after: null, greeting, messages: [{ text: 'Hi.' }] });

    await t.act('chats.start', only(fay));
    await t.act('messages.show', { history, to: { message: stored }, side: 'after' });
    assert.deepEqual(await t.texts(), ['Fay again.']);
    const [{ greeting: second }] = (await t.line()).messages;

    await assert.rejects(t.act('messages.show', { history, to: { greeting } }), /gone/, 'a message stands for it');
    await t.act('messages.useGreeting', { history, greeting });
    assert.deepEqual(await t.texts(), ['Fay here.', 'Hi.']);
    await t.act('messages.useGreeting', { history, greeting: second });
    assert.deepEqual(await t.texts(), ['Fay again.']);
    await assert.rejects(t.act('messages.useGreeting', { history, greeting: { ...second, id: second.id + 50 } }), /can’t show this greeting/);
    await bobs.act('chats.start', only(bob));
    await assert.rejects(bobs.act('messages.useGreeting', { history: bobs.history, greeting }), /can’t show this greeting/, 'another character’s history');
});

test('a version written beside a message or a first message is the last of them, and is shown', async () => {
    const wyn = await character('Wyn', ['Wyn here.', 'Wyn again.']);
    const t = tab();
    await t.act('chats.start', only(wyn));
    const { history } = t;
    const first = async () => {
        const [{ message, greeting, text, index, count, speaker, role }] = (await t.line()).messages.slice(-1);
        return { message, greeting, text, index, count, speaker, role };
    };
    const card = await first();
    assert.deepEqual([card.text, card.index, card.count, card.message], ['Wyn here.', 0, 2, null]);

    const written = { as: 'character', speaker: wyn, text: 'Wyn, written.' };
    const added = await t.act('messages.addSwipe', { history, beside: { greeting: card.greeting }, message: written });
    assert.equal(added.same, undefined);
    const own = await first();
    assert.deepEqual([own.text, own.index, own.count, own.message, own.speaker, own.role], ['Wyn, written.', 2, 3, added.message, wyn, 'assistant']);
    assert.deepEqual(await t.texts(), ['Wyn, written.']);

    await t.act('messages.show', { history, to: { message: added.message }, side: 'before' });
    assert.deepEqual(await t.texts(), ['Wyn again.']);
    const again = await t.act('messages.addSwipe', { history, beside: { greeting: (await first()).greeting }, message: written });
    assert.deepEqual([again.message, again.same], [added.message, true]);
    assert.deepEqual(await t.texts(), ['Wyn, written.']);

    const { messages: [said, reply] } = await t.act('messages.add', { history, after: added.message, messages: [{ text: 'Hi.' }, { as: 'character', speaker: wyn, text: 'Well.' }] });
    const other = await t.act('messages.addSwipe', { history, beside: { message: said }, message: { text: 'Hello.' } });
    assert.equal(other.same, undefined);
    assert.deepEqual(await t.texts(), ['Wyn, written.', 'Hello.']);
    const [{ index, count, role }] = (await t.line()).messages;
    assert.deepEqual([index, count, role], [1, 2, 'user']);
    await t.act('messages.show', { history, to: { message: other.message }, side: 'before' });
    assert.deepEqual(await t.texts(), ['Wyn, written.', 'Hi.', 'Well.']);
    assert.equal(typeof reply, 'string');
});
