import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterAll, test } from 'bun:test';

import { MODE, defaultSessionKey, newSessionKey } from './chat-engine.js';
import { chatLibrary, openChatLibrary, says, userSays } from './chat-test-library.js';
import { ITEMIZED_PROMPT_FLAG } from './prompt-itemization.js';

const library = await chatLibrary('chat-engine-test-');
afterAll(() => library.close());
const { store, chats, setGreetings, under } = library;
const [cara, ivy, you] = [await library.character('Cara'), await library.character('Ivy'), await library.persona('You')];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const at = (/** @type {number} */ minute, /** @type {Record<string, any>} */ message) => ({ ...message, send_date: `2025-10-10T10:${String(minute).padStart(2, '0')}:00.000Z` });
const greeting = at(0, says(cara, 'Cara', 'Hello!'));
const user1 = at(1, userSays(you, 'You', 'Hi Cara.', { isSmallSys: false }));
const bot1 = at(2, says(cara, 'Cara', 'How are you?', { api: 'openai', model: 'm' }));
const bot2 = at(3, says(cara, 'Cara', 'What brings you here?'));
const user2 = at(4, userSays(you, 'You', 'Just visiting.'));

const newTab = () => ({ user: 'tester', session: newSessionKey() });

async function fresh(present = [cara]) {
    const actor = newTab();
    const chat = await library.chat(present, mes => says(cara, 'Cara', mes), actor);
    const { t } = chat;
    return {
        ...chat, actor,
        visible: () => library.lineTexts(t, actor),
        steps: async () => /** @type {any} */ (await chats.sessionPosition(actor.session)).length,
        firstMessages: (range = {}, who = actor) => chats.firstMessageSwipes({ tree: t, actor: who, range: { offset: 0, limit: 20, ...range } }),
        shown: async (/** @type {{ user: string, session?: string }} */ who = actor) => {
            const { swipes, default_index, offset } = await chats.firstMessageSwipes({ tree: t, actor: /** @type {any} */ (who) });
            return swipes[default_index - offset]?.mes ?? null;
        },
    };
}

/** A greeting, then `user1`, with `bot1` and then `bot2` as replies, and `user2` after `bot2`, where the tab is. */
async function conversation() {
    const chat = await fresh();
    await chat.send(null, [greeting, user1, bot1]);
    await chat.send(user1.mes, [bot2, user2]);
    const { id } = chat;
    return { ...chat, g: id[greeting.mes], u1: id[user1.mes], b1: id[bot1.mes], b2: id[bot2.mes], u2: id[user2.mes] };
}

test('a line loads as it was sent, with the place of each message among its swipes', async () => {
    const { t, actor, g, u1, b1, b2, u2 } = await conversation();
    const placed = (/** @type {object} */ message, /** @type {string} */ node_id, index = 0, count = 1) => ({ ...message, node_id, sibling_index: index, sibling_count: count });
    const start = [placed(greeting, g), placed(user1, u1)];
    const end = [...start, placed(bot2, b2, 1, 2), placed(user2, u2)];
    assert.deepEqual(await library.line(t, actor), end);
    const loaded = /** @type {any} */ (await chats.load({ tree: t, at: b1 }));
    assert.deepEqual([loaded.messages, loaded.node_id], [[...start, placed(bot1, b1, 0, 2)], b1]);
    assert.deepEqual([(await chats.load({ tree: t, at: null }))?.messages, await chats.load({ tree: t, at: 'no such message' })], [[], null]);
});

test('a message that is sent again is stored once', async () => {
    const { t, id, actor, send } = await fresh();
    const [g] = await send(null, [greeting]);
    const append = (/** @type {string} */ after, /** @type {object[]} */ contents, /** @type {any[]} */ sendKeys = []) => chats.appendMessages({ tree: t, after, contents, sendKeys, actor });
    const [u1, b1] = (await append(g, [user1, bot1], ['k1', null])).node_ids;
    const retry = await append(g, [user1], ['k1']);
    assert.deepEqual([retry.node_ids, retry.already_stored], [[u1], [u1]]);
    assert.deepEqual((await append(u1, [bot1])).node_ids, [b1]);
    assert.deepEqual([await under(t, id[greeting.mes]), await under(t, u1)], [[u1], [b1]]);
    assert.deepEqual(await chats.storedSendKeys(t, ['k1', 'nope', 3]), ['k1']);
});

test('an edited reply is the user\'s text, and can\'t be blank or another reply\'s', async () => {
    const { t, actor, b1, b2 } = await conversation();
    const edited = { ...bot2, mes: 'What brings you here, traveler?', extra: { api: 'x' } };
    const edit = (/** @type {object[]} */ ...contents) => chats.editMessages({ tree: t, edits: contents.map(content => ({ node_id: b2, content })), actor });
    assert.deepEqual((await edit(edited)).rejected, []);
    const stored = { ...edited, extra: { ...edited.extra, generated: [] } };
    assert.deepEqual(await library.read([b2]), [stored]);
    const { rejected } = await edit({ ...edited, mes: '' }, bot1);
    assert.deepEqual(rejected.map(r => [r.reason, r.same]), [['refused to blank stored text', undefined], ['an alternative with this text already exists', { node_id: b1 }]]);
    assert.deepEqual(await library.read([b2]), [stored]);
});

test('counts the messages and words of a character', async () => {
    const [ann, me] = [await library.character('Ann'), await library.persona('Me')];
    const { send } = await fresh([ann]);
    const hers = (/** @type {string} */ mes) => says(ann, 'Ann', mes);
    await send(null, [hers('Hello!'), userSays(me, 'Me', 'Hi Ann.'), hers('How are you?')]);
    await send('Hi Ann.', [hers('What brings you here?')]);
    const { characters: [stats] } = await store.chatQuery('stats', { characters: [ann] });
    assert.deepEqual([stats.charMsgs, stats.charWords, stats.swipes], [2, 7, 1], 'without the greeting');
    assert.deepEqual((({ userMsgs, userWords }) => [userMsgs, userWords])((await store.chatQuery('stats', { characters: [me] })).characters[0]), [1, 2]);
});

test('a message can go between two and out again', async () => {
    const { t, actor, visible, b2, u2 } = await conversation();
    const before = await visible();
    const aside = userSays(you, 'You', '(an aside)');
    const { ok, node_id } = /** @type {any} */ (await chats.graftMessage({ tree: t, after: b2, before: u2, content: aside, actor }));
    assert.equal(ok, true);
    assert.deepEqual(await visible(), [...before.slice(0, 3), aside.mes, user2.mes]);
    assert.equal((await chats.cutFromPath({ tree: t, first: node_id, last: node_id, actor })).ok, true);
    assert.deepEqual(await visible(), before);
});

test('a message shows the bookmarks made at it', async () => {
    const { t, actor, u1, b1 } = await conversation();
    const mark = async (/** @type {string} */ node_id, /** @type {string} */ name, mode = MODE.following) => assert.equal((await chats.createBookmark({ tree: t, node_id, name, mode, actor })).ok, true);
    await mark(u1, 'Saved here');
    await mark(b1, 'Checkpoint', MODE.pinned);
    const extras = async () => /** @type {any} */ (await chats.load({ tree: t, at: b1 })).messages.slice(1).map((/** @type {any} */ m) => [m.extra.bookmark_link, m.extra.branches]);
    assert.deepEqual(await extras(), [['Saved here', ['Saved here']], ['Checkpoint', ['Checkpoint']]]);

    const marks = async () => (await chats.bookmarks({ tree: t, limit: 10 })).rows;
    const [saved, checkpoint] = await marks();
    assert.deepEqual([saved, checkpoint].map(b => [b.name, b.mode, b.at]), [['Saved here', 'following', u1], ['Checkpoint', 'pinned', b1]]);
    const change = (/** @type {string} */ bookmark, /** @type {object} */ to, tree = t) => chats.changeBookmark({ tree, bookmark, change: to });
    await change(checkpoint.id, { name: 'Renamed', mode: MODE.following });
    assert.deepEqual((await chats.bookmarks({ tree: t, after: saved.id, limit: 10 })).rows.map(b => [b.name, b.mode]), [['Renamed', 'following']]);
    assert.deepEqual(await change(saved.id, { delete: true }), { ok: true });
    assert.deepEqual((await marks()).map(b => b.name), ['Renamed']);
    assert.deepEqual(await extras(), [[undefined, undefined], ['Renamed', ['Renamed']]]);
    assert.deepEqual(await change(checkpoint.id, { name: 'x' }, await library.history([cara])), { ok: false, reason: 'unknown bookmark' });
});

test('lists tabs by where they were last, with their names', async () => {
    const { t, actor, g, u2, visible, steps } = await conversation();
    const inTree = (p = {}) => chats.sessionsInTree({ tree: t, limit: 10, ...p });
    const [row] = (await inTree()).rows;
    assert.deepEqual([row.session, row.name, row.at, row.message_count, row.last_mes], [actor.session, null, u2, (await visible()).length, user2.mes]);
    const name = async () => (await chats.recentSessions({ limit: 1 })).rows.map(r => [r.session, r.name]);
    const before = await steps();
    await chats.nameSession({ session: actor.session, name: 'Evening', actor });
    assert.deepEqual(await name(), [[actor.session, 'Evening']]);
    await chats.nameSession({ session: actor.session, name: null, actor });
    assert.deepEqual(await name(), [[actor.session, null]]);
    assert.equal(await steps(), before, 'a name is no step');

    const second = newTab();
    await chats.goTo({ tree: t, node_id: g, actor: second });
    const page = await inTree({ limit: 1 });
    assert.deepEqual([page.rows.map(r => r.session), page.more], [[second.session], true]);
    assert.deepEqual((await inTree({ limit: 1, before: page.rows[0].position })).rows.map(r => r.session), [actor.session]);
    assert.deepEqual(await chats.deleteSession(second.session), { ok: true });
    assert.deepEqual((await inTree()).rows.map(r => r.session), [actor.session]);
    assert.deepEqual(await chats.deleteSession(second.session), { ok: false, reason: 'unknown session' });
});

test('a tab steps back and forward through where it was', async () => {
    const { t, actor, b1, u1, u2, steps } = await conversation();
    const go = (/** @type {string | null} */ node_id) => chats.goTo({ tree: t, node_id, actor });
    const step = (/** @type {boolean} */ back, who = actor) => chats.step({ back, actor: who });
    assert.deepEqual(await go(b1), { ok: true });
    const before = await steps();
    assert.deepEqual(await go(u1), { ok: true });
    assert.deepEqual([await chats.pointer(actor.session), await steps()], [{ tree: t, at: b1 }, before], 'it is on the line shown already');
    assert.deepEqual(await go(null), { ok: true });
    assert.deepEqual(await chats.pointer(actor.session), { tree: t, at: null });
    assert.deepEqual(await go('no such message'), { ok: false, reason: 'unknown node' });

    const all = await steps();
    assert.deepEqual([await step(true), await step(true)], [{ ok: true, tree: t, at: b1 }, { ok: true, tree: t, at: u2 }]);
    assert.deepEqual(await chats.pointer(actor.session), { tree: t, at: u2 });
    assert.deepEqual(await step(false), { ok: true, tree: t, at: b1 });
    assert.equal(await steps(), all);
    await go(u2);
    assert.deepEqual(await step(false), { ok: false, reason: 'nothing forward' });
    assert.deepEqual(await step(true, newTab()), { ok: false, reason: 'nothing back' });
});

test('a tab without a session, or with a deleted one, has the user\'s default', async () => {
    const { t, actor, send } = await fresh();
    await send(null, [greeting]);
    const resolve = (/** @type {string} */ header) => chats.resolveSession({ tree: t, user: actor.user, header });
    const byDefault = { session: null, identifier: defaultSessionKey(actor.user, t) };
    for (const session of [actor.session, newSessionKey()]) assert.deepEqual(await resolve(session), { session, identifier: session });
    assert.deepEqual(await resolve('none'), byDefault);
    await chats.deleteSession(actor.session);
    assert.deepEqual(await resolve(actor.session), byDefault);
    assert.match(newSessionKey(), UUID);
});

test('added openings are stored once and move no tab', async () => {
    const { t, actor, send, visible } = await fresh();
    const g = (/** @type {number} */ n) => at(n, says(cara, 'Cara', `Greeting ${n}`));
    const add = (/** @type {object[]} */ ...contents) => chats.addFirstMessages({ tree: t, contents, actor: { user: actor.user } });
    const first = await add(g(1), g(2), { ...g(9), mes: '   ' });
    const [g1, g2] = first.node_ids;
    assert.deepEqual(first, { ok: true, node_ids: [g1, g2, null], added: 2, total: 2 });
    const second = await add(g(2), g(3));
    assert.deepEqual(second, { ok: true, node_ids: [g2, second.node_ids[1]], added: 1, total: 3 });
    assert.equal(await chats.pointer(actor.session), null);
    const before = await store.chatQuery('nextIds', {});
    await add(g(1));
    assert.deepEqual(await store.chatQuery('nextIds', {}), before);

    await send(null, ['Greeting 5']);
    assert.deepEqual((await chats.swipes({ node_id: /** @type {string} */ (g1) }))?.swipes.map(x => x.mes), ['Greeting 1', 'Greeting 2', 'Greeting 3', 'Greeting 5']);
    assert.deepEqual(await visible(), ['Greeting 5']);
});

test('swipes come in pages', async () => {
    const { id, send } = await fresh();
    await send(null, ['g', 'r0']);
    await send('g', ['r1']);
    await send('g', ['r2']);
    const page = async (/** @type {string} */ of, range = {}) => {
        const found = await chats.swipes({ node_id: of, ...range });
        return found && [found.selected, found.total, found.swipes.map(x => [x.node_id, x.mes])];
    };
    const all = ['r0', 'r1', 'r2'].map(mes => [id[mes], mes]);
    assert.deepEqual(await page(id.r1), [1, 3, all]);
    assert.deepEqual(await page(id.r2, { offset: 1, limit: 1 }), [2, 3, [all[1]]]);
    assert.deepEqual(await page(id.r0, { limit: 0 }), [0, 3, []]);
    assert.equal(await page('no such message'), null);
});

/** A chat with a character of its own, whose greetings are 5, 7 and 9, the default 7. */
async function greeted() {
    const name = `Greeter ${newSessionKey()}`;
    const texts = { 5: 'Greeting 1', 7: 'Greeting 2', 9: 'Greeting 3' };
    const listed = (/** @type {Record<number, string>} */ of) => Object.entries(of).map(([id, text]) => ({ id: Number(id), text }));
    const card = await library.character(name, listed(texts), 7);
    const chat = await fresh([card]);
    const contents = (/** @type {number | null} */ id, /** @type {string} */ mes) => says(card, name, mes, id === null ? {} : { greeting_id: id });
    return {
        ...chat, card, texts, contents,
        write: (/** @type {Record<number, string>} */ of, /** @type {number | null} */ defaultId) => setGreetings(card, listed(of), defaultId),
        choose: (/** @type {number} */ id) => chats.useCardGreeting({ tree: chat.t, greeting: { card, id }, actor: chat.actor }),
        add: async (/** @type {number | null} */ id, /** @type {string} */ mes, p = {}) => (await chats.addFirstMessages({ tree: chat.t, contents: [contents(id, mes)], actor: { user: chat.actor.user }, ...p })).node_ids[0],
        listed: async () => (await chat.firstMessages()).swipes.map(x => x.mes),
    };
}

test('a chosen greeting stays shown while its card has it, until the default is another', async () => {
    const { t, actor, texts, write, choose, shown } = await greeted();
    const { 9: third, ...others } = texts;
    assert.equal(await shown(), 'Greeting 2');
    await choose(9);
    assert.deepEqual([await shown(), await shown({ user: actor.user })], ['Greeting 3', 'Greeting 3'], 'also for this user without a tab');
    await write({ ...others, 9: `${third}, edited` }, 7);
    assert.equal(await shown(), 'Greeting 3, edited');
    await write(others, 7);
    assert.equal(await shown(), 'Greeting 2');
    await write({ ...others, 9: third }, 5);
    assert.equal(await shown(), 'Greeting 1');

    await choose(9);
    assert.equal(await shown(), 'Greeting 3');
    await chats.goTo({ tree: t, node_id: null, actor });
    assert.equal(await chats.cardChoice(t, { session: await library.sessionId(actor), user: null }), null);
    assert.equal(await shown(), 'Greeting 1');
    await write(texts, null);
    assert.equal(await shown(), 'Greeting 1', 'without a default, the first');
    await write({}, null);
    assert.deepEqual(await chats.firstMessageSwipes({ tree: t, actor }), { has_saved_chats: false, total: 0, stored: 0, default_index: 0, offset: 0, swipes: [] });
    assert.deepEqual(await choose(9), { ok: false, reason: 'no such greeting' });
});

test('stored openings are listed with the greeting they come from', async () => {
    const { t, add, contents, listed, firstMessages, actor } = await greeted();
    const said = (await chats.appendMessages({ tree: t, after: null, contents: [userSays(you, 'You', 'hello')], actor })).node_ids[0];
    const landed = await firstMessages();
    assert.deepEqual(landed.swipes.map(x => [x.mes, x.extra.greeting_id]), [['Greeting 1', 5], ['Greeting 2', 7], ['Greeting 3', 9], ['hello', undefined]]);
    assert.deepEqual([landed.stored, landed.swipes[landed.default_index].node_id], [1, said]);

    const holder = /** @type {string} */ (await add(5, 'Greeting 1'));
    const edited = await add(9, 'Greeting 3, edited in the chat');
    await add(7, 'Greeting 2, said again');
    await add(4, 'From a deleted greeting');
    const { swipes } = await firstMessages();
    assert.deepEqual(swipes.map(x => [x.mes, x.node_id === null]), [
        ['Greeting 1', false], ['Greeting 2, said again', false], ['Greeting 2', true], ['Greeting 3, edited in the chat', false], ['Greeting 3', true],
        ['hello', false], ['From a deleted greeting', false],
    ]);
    assert.deepEqual([typeof swipes[0].extra.greeting_hash, swipes[3].extra.greeting_hash], ['number', undefined]);

    await add(9, 'Greeting 3, edited again');
    const copy = /** @type {string} */ (await add(9, 'Greeting 3, a copy', { insertAt: { from: edited } }));
    assert.deepEqual((await listed()).slice(3, 7), ['Greeting 3, edited in the chat', 'Greeting 3, a copy', 'Greeting 3, edited again', 'Greeting 3']);
    const [{ rank, total }] = await store.chatQuery('ranks', { ids: await chats.messageIds([copy]) });
    assert.deepEqual([Number(rank), Number(total)], [2, 3]);
    const all = await firstMessages();
    for (let offset = 0; offset < all.total; offset++) assert.deepEqual((await firstMessages({ offset, limit: 3 })).swipes, all.swipes.slice(offset, offset + 3));

    await add(5, 'Greeting 1, edit 1');
    await add(5, 'Greeting 1, edit 2');
    await add(5, 'Greeting 1, edit 3', { insertAt: { from: holder } });
    const edits = ['Greeting 1, edit 1', 'Greeting 1, edit 2', 'Greeting 1, edit 3'];
    const before = await listed();
    assert.deepEqual(before.slice(0, 4), [...edits, 'Greeting 1'], 'the greeting itself stays last');
    const edit = async (/** @type {string} */ node_id, /** @type {string} */ mes) => assert.deepEqual((await chats.editMessages({ tree: t, edits: [{ node_id, content: contents(5, mes) }], actor })).rejected, []);
    await edit(/** @type {string} */ ((await firstMessages()).swipes[0].node_id), 'Greeting 1, retold');
    assert.deepEqual(await listed(), ['Greeting 1, retold', ...before.slice(1)]);
    await edit(holder, 'Greeting 1, also retold');
    assert.deepEqual((await listed()).slice(0, 5), ['Greeting 1, retold', ...edits.slice(1), 'Greeting 1, also retold', 'Greeting 1']);
});

test('a tab that hasn\'t gone anywhere keeps showing its greeting as an opening is added', async () => {
    const { add, shown, actor } = await greeted();
    assert.equal(await shown(), 'Greeting 2');
    await add(5, 'Another greeting.', { keep: actor.session });
    assert.equal(await shown(), 'Greeting 2');
    assert.equal(await shown({ user: 'someone else', session: newSessionKey() }), 'Another greeting.');
});

test('swipes go where they are put', async () => {
    const { t, id, actor, send } = await fresh();
    await send(null, ['g', 'A']);
    await send('g', ['B', 'x']);
    await send('g', ['C']);
    const swipes = async () => library.texts(await under(t, id.g));
    const put = async (/** @type {string} */ mes, /** @type {any} */ insertAt) => {
        [id[mes]] = (await chats.appendMessages({ tree: t, after: id.g, contents: [says(cara, 'Cara', mes)], insertAt, actor })).node_ids;
    };
    assert.deepEqual(await swipes(), ['A', 'B', 'C']);
    await put('A2', { from: id.A });
    await put('A3', { from: id.A });
    assert.deepEqual(await swipes(), ['A', 'A2', 'A3', 'B', 'C']);
    const window = await chats.swipes({ node_id: id.A2, offset: 2, limit: 2 });
    assert.deepEqual([window?.selected, window?.total, window?.swipes.map(x => x.mes)], [1, 5, ['A3', 'B']]);
    await put('A2b', { from: id.A2 });
    await put('A4', { from: id.A });
    assert.deepEqual(await swipes(), ['A', 'A2', 'A2b', 'A3', 'A4', 'B', 'C']);
    await put('first', { first: true });
    assert.deepEqual((await swipes()).slice(0, 2), ['first', 'A']);

    const place = (/** @type {string} */ mes, /** @type {string} */ after) => chats.placeMessage({ tree: t, node_id: id[mes], insertAt: { after: id[after] }, actor });
    assert.deepEqual(await place('C', 'A'), { ok: true });
    assert.deepEqual(await swipes(), ['first', 'A', 'C', 'A2', 'A2b', 'A3', 'A4', 'B']);
    assert.deepEqual(await place('A3', 'g'), { ok: false, reason: 'not an alternative of it' });
    const { ok, node_id } = /** @type {any} */ (await chats.graftMessage({ tree: t, after: id.g, before: id.B, content: userSays(you, 'You', '(an aside)'), actor }));
    assert.equal(ok, true);
    assert.deepEqual(await swipes(), ['first', 'A', 'C', 'A2', 'A2b', 'A3', 'A4', '(an aside)'], 'it has the place of what it is before');
    assert.deepEqual([await under(t, node_id), await under(t, id.B)], [[id.B], [id.x]]);
});

test('keeps the prompt a message was made from', async () => {
    const { t, id, send } = await fresh([cara, ivy]);
    await send(null, ['Hi from Cara.', userSays(you, 'You', 'Hello both.'), says(ivy, 'Ivy', 'Hi from Ivy.'), 'Cara again.']);
    const [hello, first, second] = ['Hello both.', 'Hi from Ivy.', 'Cara again.'].map(mes => id[mes]);
    const entry = (/** @type {number} */ n) => ({ ...(n === 1 ? { rawPrompt: 'the prompt' } : {}), total: n * 10 });
    const record = (/** @type {string} */ node_id, /** @type {number} */ n) => chats.recordItemization({ node_id, entry: { mesId: n, ...entry(n) } });
    assert.deepEqual([await record(first, 1), await record(second, 2), await record(second, 2), await record('no such message', 2)], ['written', 'written', 'unchanged', 'no-message']);
    assert.deepEqual(await chats.readItemization({ node_id: second }), { entry: entry(2), previous_node_id: first });
    assert.equal(await chats.readItemization({ node_id: hello }), null);
    const flags = async () => /** @type {any} */ (await chats.load({ tree: t, at: second })).messages.map((/** @type {any} */ m) => m.extra[ITEMIZED_PROMPT_FLAG] === true);
    assert.deepEqual(await flags(), [false, false, true, true]);
    assert.equal(await chats.clearItemizations({ batch: 1, pause: 0 }), 2);
    assert.deepEqual([await chats.readItemization({ node_id: first }), await chats.readItemization({ node_id: second }), await flags()], [null, null, Array(4).fill(false)]);
});

test('messages are known by UUIDs, which stay when the library is opened again', async () => {
    const own = await chatLibrary('chat-engine-test-reopened-');
    const character = await own.character('Cara');
    const { t, id, send } = await own.chat([character], mes => says(character, 'Cara', mes), newTab());
    await send(null, ['one', 'two', 'three']);
    const nodes = [id.one, id.two, id.three];
    for (const node of nodes) assert.match(node, UUID);
    assert.equal(new Set(nodes).size, 3);
    const stored = await own.chats.messageIds(nodes);
    assert.deepEqual(await own.chats.messageIds(stored.map(String)), [null, null, null], 'the store\'s own numbers name nothing');
    assert.equal(await own.chats.load({ tree: t, at: String(stored[2]) }), null);
    await own.lib.close();

    const again = await openChatLibrary(own.dir);
    try {
        assert.deepEqual(await again.chats.messageIds(nodes), stored);
        assert.deepEqual((await again.chats.load({ tree: t, at: id.three }))?.messages.map(m => m.node_id), nodes);
    } finally {
        await again.lib.close();
        fs.rmSync(own.dir, { recursive: true, force: true });
    }
});
