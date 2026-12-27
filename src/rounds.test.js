import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, test } from 'bun:test';

import express from 'express';

import './fetch-patch.js';

const { emptyUser, seedMessages, sessionPath, repliesOf, treeOf } = await import('../tests/converted-user.fixture.js');
const { MODE, newSessionKey } = await import('./chat-engine.js');
const { statementKey } = await import('./held.js');
const { isAutomatic, startAutomatic, stopAutomatic } = await import('./automatic-replies.js');
const { generateTurn, promptNow } = await import('./endpoints/generation.js');
const { failedRounds, isUnwantedReply, roundEvents, roundOf, runningRounds, startRound, stopRound } = await import('./rounds.js');
const { promptRequest, quietReply, startReply } = await import('./reply-start.js');
const { unstoredReply, unstoredText } = await import('./assistant-reply-persist.js');
const { noteReplyText } = await import('./reply-reasoning.js');
const { writeAllSettings } = await import('./settings-store.js');
const { readingPerRequest } = await import('./user-stores.js');

const user = await emptyUser('st-rounds-test-');
globalThis.DATA_ROOT = user.dataRoot;
const { directories, store } = user;

const people = ['Ada', 'Bo', 'Cy'];
/** @type {Record<string, bigint>} */
const ids = {};
for (const name of people) {
    ({ id: ids[name] } = await store.lib.writeCard({ avatar: `${name}.png` }, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name} is described.`, extensions: {} } })));
}

/** @typedef {{ prompt: string, answer: (text: string) => void, gone: Promise<void> }} Asked */

/** What the backend was asked, not answered yet. @type {Asked[]} */
const asked = [];
/** @type {((asked: Asked) => void)[]} */
const waiting = [];
/** @type {() => Promise<Asked>} */
const nextAsked = () => new Promise(resolve => {
    const already = asked.shift();
    if (already) resolve(already);
    else waiting.push(resolve);
});
const backend = http.createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
        response.setHeader('Content-Type', 'application/json');
        if ((request.url ?? '').includes('/models')) return response.end(JSON.stringify({ data: [] }));
        const one = {
            prompt: String(JSON.parse(raw).prompt),
            answer: (/** @type {string} */ text) => void response.end(JSON.stringify({ choices: [{ text }] })),
            gone: new Promise(resolve => response.once('close', () => resolve(undefined))),
        };
        const taker = waiting.shift();
        if (taker) taker(one);
        else asked.push(one);
    });
});
await new Promise(resolve => backend.listen(0, '127.0.0.1', () => resolve(undefined)));

const app = express();
app.use(express.json());
app.use((request, _response, next) => {
    /** @type {any} */ (request).user = user.user;
    next();
});
app.use(readingPerRequest);
// Answers with the first turn of the round it starts.
app.post('/api/generation/generate', async (request, response) => {
    const turn = await startRound(request, generateTurn).turn(0);
    turn?.response.answer(response);
});
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/generation`;

afterAll(async () => {
    server.closeAllConnections();
    backend.closeAllConnections();
    server.close();
    backend.close();
    await user.close();
});

/** @param {Record<string, unknown>} [settings] */
function withSettings(settings = {}) {
    writeAllSettings(directories, {
        main_api: 'textgenerationwebui', username: 'Tester', amount_gen: 100, max_context: 4096,
        power_user: { instruct: { enabled: false }, context: {}, reasoning: {}, sysprompt: {}, ...settings },
        world_info: { globalSelect: [], charLore: [] }, world_info_settings: {},
        textgenerationwebui_settings: { type: 'generic', generic_model: 'm', server_urls: { generic: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (backend.address()).port}` } },
        extension_settings: { cfg: {} },
    });
}
beforeEach(() => {
    withSettings();
    asked.length = 0;
});

const said = (/** @type {string} */ name, /** @type {unknown} */ value) => {
    const statement = { set: { key: 'name', equals: name }, aspect: 'value', value };
    return { [statementKey(statement)]: statement };
};

/** @param {{ members?: string[], muted?: string[], choosing?: string, delay?: number }} [of] */
async function newChat({ members = people, muted = [], choosing = 'list', delay = 5 } = {}) {
    const { tree } = await store.chats.start({
        people: members.map(name => ({ character: ids[name], muted: muted.includes(name) })),
        set: { ...said('replies/choosing', choosing), ...said('replies/automatic_delay', delay) }, actor: { user: 'u', session: null },
    });
    return { tree: String(tree), avatars: members.map(name => `${name}.png`) };
}
/** @param {import('../tests/converted-user.fixture.js').People} chat */
const at = async chat => ({ history: String(await treeOf(store, chat)) });

const wrote = (/** @type {string} */ text) => ({ message: { text }, message_ref: randomUUID() });

/**
 * @param {Record<string, unknown>} body
 * @param {{ session: string, id?: string, signal?: AbortSignal }} tab
 */
const generate = (body, { session, id = randomUUID(), signal }) => fetch(`${url}/generate`, {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'X-ST-Session': session, 'X-Generation-Id': id }, body: JSON.stringify({ type: 'normal', node_id: null, ...body }),
});
const turnOf = (/** @type {Response} */ response) => JSON.parse(decodeURIComponent(response.headers.get('X-ST-Turn') ?? 'null'));

/** Answers whatever the backend is asked with the speaker's name, until the round is over. */
async function answerAll(/** @type {string} */ id) {
    const round = roundOf(id, 'u');
    if (!round) throw new Error('no such round');
    /** @type {string[]} */
    const prompts = [];
    let over = false;
    void round.done.then(() => { over = true; });
    while (!over) {
        const one = await Promise.race([nextAsked(), round.done]);
        if (!one) break;
        prompts.push(one.prompt);
        one.answer(`${speakerIn(one.prompt)} speaks.`);
    }
    waiting.length = 0;
    return prompts;
}
const speakerIn = (/** @type {string} */ prompt) => prompt.trimEnd().split('\n').at(-1)?.replace(':', '');

test('a round goes on, each speaker after the last, when the page that asked is gone', async () => {
    const chat = await newChat();
    const session = newSessionKey();
    const page = new AbortController();
    const id = randomUUID();
    const request = generate({ ...await at(chat), ...wrote('Hello all.') }, { session, id, signal: page.signal }).catch(() => null);
    const first = await nextAsked();
    page.abort();
    await request;
    assert.deepEqual(runningRounds('u').map(round => [round.current.speaker?.name, round.waiting.map(({ name }) => name)]), [['Ada', ['Bo', 'Cy']]]);
    first.answer('Ada speaks.');
    const later = await answerAll(id);

    assert.deepEqual(later.map(speakerIn), ['Bo', 'Cy']);
    assert.match(later[0], /Ada speaks\./, 'the next speaker reads the one before');
    const line = await sessionPath(store, chat, session);
    assert.deepEqual(line.map(message => [message.name, message.mes]), [['Tester', 'Hello all.'], ['Ada', 'Ada speaks.'], ['Bo', 'Bo speaks.'], ['Cy', 'Cy speaks.']]);
    assert.deepEqual(line.map(message => message.speaker), ['nobody', ...people.map(name => String(ids[name]))], 'each reply says who spoke');
    assert.equal(new Set(line.slice(1).map(message => message.extra.gen_id)).size, 1);
    assert.deepEqual(runningRounds('u'), []);
});

test('a card that can\'t be put together doesn\'t keep the others from replying', async () => {
    const { id } = await store.lib.writeCard({ avatar: 'Dee.png' }, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Dee', extensions: { talkativeness: '0' } } }));
    await store.lib.store.commit([{ kind: 'valueDelete', entity: id, field: 'name:data' }]);
    ids.Dee = id;
    const chat = await newChat({ members: ['Ada', 'Dee'], choosing: 'natural' });
    const round = randomUUID();
    const request = generate({ ...await at(chat), ...wrote('Ada, are you there?') }, { session: newSessionKey(), id: round });
    const first = await nextAsked();
    assert.equal(speakerIn(first.prompt), 'Ada');
    stopRound(round, 'u');
    first.answer('');
    await request.catch(() => null);
});

test('each turn can be read as it starts, and none after the last', async () => {
    const chat = await newChat({ members: ['Ada', 'Bo'] });
    const session = newSessionKey();
    const id = randomUUID();
    const first = generate({ ...await at(chat), ...wrote('Hi.') }, { session, id });
    (await nextAsked()).answer('One.');
    const said = turnOf(await first);
    assert.deepEqual({ ...said, round: null }, { round: null, n: 0, type: 'normal', speaker: { id: String(ids.Ada), avatar: 'Ada.png', name: 'Ada' }, last: false });
    assert.equal((await (await first).json()).reply.mes, 'One.');

    const round = /** @type {NonNullable<ReturnType<typeof roundOf>>} */ (roundOf(said.round, 'u'));
    const second = await round.turn(1);
    (await nextAsked()).answer('Two.');
    await round.done;
    assert.deepEqual([second?.speaker?.name, second?.entry.persisted?.mes], ['Bo', 'Two.']);
    assert.equal(await round.turn(2), null);
});

test('stopping ends the round from anywhere, by any of its ids', async () => {
    for (const by of ['first turn', 'current turn', 'round']) {
        const chat = await newChat();
        const session = newSessionKey();
        const id = randomUUID();
        const request = generate({ ...await at(chat), ...wrote('Hello.') }, { session, id });
        (await nextAsked()).answer('Ada speaks.');
        await request;
        const second = await nextAsked();
        const round = /** @type {NonNullable<ReturnType<typeof roundOf>>} */ (roundOf(id, 'u'));
        const stopped = await stopRound({ 'first turn': id, 'current turn': round.current.entry.id, round: round.id }[by] ?? '', 'u');
        assert.equal(stopped.state, by === 'first turn' ? 'finished' : 'stopped', by);
        assert.equal(stopped.turn, 1, by);
        await second.gone;
        await round.done;
        assert.deepEqual((await sessionPath(store, chat, session)).map(message => message.name), ['Tester', 'Ada'], by);
        assert.equal(asked.length, 0, `${by}: nobody else is asked`);
    }
    assert.equal(roundOf(runningRounds('u')[0]?.id ?? '', 'u'), undefined);
    assert.deepEqual(await stopRound(randomUUID(), 'u'), { state: 'unknown' });
});

test('one person present: the same way, one turn, and the page is told it is the last', async () => {
    const session = newSessionKey();
    const request = generate({ ...await at({ avatar: 'Ada.png' }), ...wrote('Hello.') }, { session });
    (await nextAsked()).answer('Hi.');
    const turn = turnOf(await request);
    assert.deepEqual([turn.speaker.name, turn.last], ['Ada', true]);
    const line = await sessionPath(store, { avatar: 'Ada.png' }, session);
    assert.deepEqual(line.map(message => [message.mes, message.speaker]), [['Hello.', 'nobody'], ['Hi.', String(ids.Ada)]]);
});

test('regenerating goes back to the first reply of the round and keeps what was there', async () => {
    const chat = await newChat({ members: ['Ada', 'Bo'] });
    const session = newSessionKey();
    const id = randomUUID();
    void generate({ ...await at(chat), ...wrote('Hello.') }, { session, id });
    (await nextAsked()).answer('Old Ada.');
    (await nextAsked()).answer('Old Bo.');
    await roundOf(id, 'u')?.done;
    const before = await sessionPath(store, chat, session);
    const tree = BigInt((await at(chat)).history);
    await store.chats.createBookmark({ tree, node_id: before[2].node_id, name: 'Here', mode: MODE.following, actor: { user: 'u', session } });

    const again = randomUUID();
    const request = generate({ type: 'regenerate', ...await at(chat), node_id: before[2].node_id }, { session, id: again });
    const one = await nextAsked();
    assert.doesNotMatch(one.prompt, /Old/);
    one.answer('New Ada.');
    await request;
    const two = await nextAsked();
    assert.match(two.prompt, /New Ada/);
    two.answer('New Bo.');
    await roundOf(again, 'u')?.done;

    const now = await sessionPath(store, chat, session);
    assert.deepEqual(now.map(message => message.mes), ['Hello.', 'New Ada.', 'New Bo.']);
    assert.equal((await store.chats.bookmarks({ tree, limit: 1 })).rows[0].at, now[2].node_id);
    assert.deepEqual((await repliesOf(store, chat, before[0].node_id)).map(reply => reply.mes), ['Old Ada.', 'New Ada.']);
});

test('regenerating with one person present replaces the last reply, or replies to the user\'s message', async () => {
    const owner = { avatar: 'Bo.png' };
    const session = newSessionKey();
    const said = (/** @type {string} */ mes, is_user = false) => ({ name: is_user ? 'Tester' : 'Bo', is_user, mes, send_date: 1, extra: {} });
    const ids = await seedMessages(store, owner, null, [said('Hello.', true), said('One.'), said('Two.')], { session });
    const request = generate({ type: 'regenerate', ...await at({ avatar: 'Bo.png' }), node_id: ids[2] }, { session });
    (await nextAsked()).answer('New two.');
    await (await request).json();
    assert.deepEqual((await sessionPath(store, owner, session)).map(message => message.mes), ['Hello.', 'One.', 'New two.']);

    const [asking] = await seedMessages(store, owner, ids[1], [said('Well?', true)], { session });
    const reply = generate({ type: 'regenerate', ...await at({ avatar: 'Bo.png' }), node_id: asking }, { session });
    (await nextAsked()).answer('Well.');
    assert.equal(turnOf(await reply).type, 'normal');
    assert.deepEqual((await sessionPath(store, owner, session)).map(message => message.mes), ['Hello.', 'One.', 'Well?', 'Well.']);
});

test('swipe and continue are by whoever wrote the message; without that it is refused', async () => {
    const chat = await newChat();
    const session = newSessionKey();
    const said = (/** @type {Record<string, unknown>} */ more) => ({ name: 'Ada', is_user: false, mes: 'I say', send_date: 1, extra: {}, ...more });
    const [first] = await seedMessages(store, chat, null, [said({ speaker: String(ids.Cy) })], { session });
    for (const type of ['swipe', 'continue']) {
        const request = generate({ type, ...await at(chat), node_id: first }, { session });
        const one = await nextAsked();
        assert.match(one.prompt, /Cy is described/, type);
        one.answer(' more.');
        assert.equal(turnOf(await request).speaker.name, 'Cy', type);
    }
    const [unattributed] = await seedMessages(store, chat, first, [said({ mes: 'By nobody.', speaker: 'unknown' })], { session });
    const refused = await generate({ type: 'swipe', ...await at(chat), node_id: unattributed }, { session });
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error.message, /doesn't say which character wrote it/);
    const [gone] = await seedMessages(store, chat, first, [said({ mes: 'By the deleted.', speaker: '999999' })], { session });
    assert.match((await (await generate({ type: 'swipe', ...await at(chat), node_id: gone }, { session })).json()).error.message, /not found/);
});

test('nobody replies: the user\'s message is stored and the page is told', async () => {
    const cases = /** @type {const} */ ([[{ choosing: 'manual' }, 'nobody_chosen'], [{ muted: people }, 'nobody_chosen'], [{ members: [] }, 'nobody_present']]);
    for (const [of, why] of cases) {
        const chat = await newChat(of);
        const session = newSessionKey();
        const sent = wrote('Anyone?');
        const answer = await (await generate({ ...await at(chat), ...sent }, { session })).json();
        assert.equal(answer.no_reply, why);
        assert.equal(answer.stored[0].ref, sent.message_ref);
        assert.deepEqual((await sessionPath(store, chat, session)).map(message => message.mes), ['Anyone?']);
        if ('choosing' in of) continue;
        const again = await (await generate({ ...await at(chat), node_id: answer.stored[0].node_id }, { session })).json();
        assert.deepEqual(again, { no_reply: why });
    }
});

test('quiet and impersonated replies are one turn, stored nowhere, and end with the page', async () => {
    const chat = await newChat();
    const session = newSessionKey();
    const page = new AbortController();
    const quiet = generate({ type: 'quiet', ...await at(chat), quiet_prompt: 'Sum it up.' }, { session, signal: page.signal }).catch(() => null);
    const one = await nextAsked();
    page.abort();
    await quiet;
    await one.gone;
    const impersonated = generate({ type: 'impersonate', ...await at(chat) }, { session });
    (await nextAsked()).answer('I wave.');
    const response = await impersonated;
    assert.equal(turnOf(response).last, true);
    assert.equal((await response.json()).generated.text.trim(), 'I wave.');
    assert.deepEqual(await sessionPath(store, chat, session), []);
});

test('auto-swipe asks again until a reply is wanted, and only while a page reads', async () => {
    withSettings({ auto_swipe: true, auto_swipe_minimum_length: 10, auto_swipe_blacklist: [], auto_swipe_blacklist_threshold: 2 });
    const chat = await newChat({ members: ['Ada', 'Bo'] });
    const session = newSessionKey();
    const first = generate({ ...await at(chat), ...wrote('Hello.') }, { session });
    (await nextAsked()).answer('Short.');
    const { round } = turnOf(await first);
    const second = await roundOf(round, 'u')?.turn(1);
    (await nextAsked()).answer('Long enough now.');
    assert.deepEqual([second?.type, second?.speaker?.name], ['swipe', 'Ada']);
    const third = await nextAsked();
    assert.equal(speakerIn(third.prompt), 'Bo');
    third.answer('Short.');
    await roundOf(round, 'u')?.done;
    assert.deepEqual((await sessionPath(store, chat, session)).map(message => message.mes), ['Hello.', 'Long enough now.', 'Short.']);
});

test('unwanted replies', () => {
    const rules = { minimum: 5, blocked: ['orb', 'shiver'], threshold: 2 };
    assert.equal(isUnwantedReply('  Hey ', rules), true);
    assert.equal(isUnwantedReply('', rules), false);
    assert.equal(isUnwantedReply('An orb shines.', rules), false);
    assert.equal(isUnwantedReply('An orb, a shiver.', rules), true);
    assert.equal(isUnwantedReply('Orbs, shivers.', rules), false);
    assert.equal(isUnwantedReply('An orb, a shiver.', { ...rules, threshold: 0 }), false);
});

test('auto-continue goes on until the reply is long enough or adds nothing', async () => {
    withSettings({ auto_continue: { enabled: true, allow_chat_completions: false, target_length: 12 } });
    const session = newSessionKey();
    const owner = { avatar: 'Cy.png' };
    const first = generate({ ...await at({ avatar: 'Cy.png' }), ...wrote('Tell me.') }, { session });
    (await nextAsked()).answer('It was a dark');
    const { round } = turnOf(await first);
    const second = await nextAsked();
    assert.match(second.prompt, /It was a dark$/);
    second.answer(' and stormy night, and the rain fell in torrents all over the town.');
    await roundOf(round, 'u')?.done;
    assert.deepEqual((await sessionPath(store, owner, session)).map(message => message.mes), ['Tell me.', 'It was a dark and stormy night, and the rain fell in torrents all over the town.']);

    const last = (await sessionPath(store, owner, session))[1].node_id;
    withSettings({ auto_continue: { enabled: true, allow_chat_completions: false, target_length: 400 } });
    const again = randomUUID();
    void generate({ type: 'continue', ...await at({ avatar: 'Cy.png' }), node_id: last }, { session, id: again });
    (await nextAsked()).answer(' Yes.');
    await roundOf(again, 'u')?.done;
    assert.equal(asked.length, 0);
});

test('a tab that went to another chat isn\'t brought back by a reply', async () => {
    const chat = await newChat({ members: ['Ada', 'Bo'] });
    const session = newSessionKey();
    const id = randomUUID();
    void generate({ ...await at(chat), ...wrote('Hello.') }, { session, id });
    const first = await nextAsked();
    const elsewhere = await newChat();
    const [there] = await seedMessages(store, elsewhere, null, [{ name: 'Tester', is_user: true, mes: 'Here now.', send_date: 1, extra: {} }], { session });
    first.answer('Ada speaks.');
    (await nextAsked()).answer('Bo speaks.');
    await roundOf(id, 'u')?.done;
    assert.deepEqual(await store.chats.pointer(session), { tree: await treeOf(store, elsewhere), at: there });
});

test('a reply asked for over the connection: the message is stored first, and what is written can be read as it comes', async () => {
    const owner = await newChat({ members: ['Ada'] });
    const session = newSessionKey();
    const { history } = await at(owner);
    const context = { user: { handle: 'u', directories: /** @type {any} */ (directories) }, session, actsFor: session, device: null, chat: null };
    /** @type {any} */
    let pending;
    const written = Promise.withResolvers();
    const round = startReply(context, { history, type: 'normal', at: null, message: { text: 'Hello.', sendKey: randomUUID() } }, async (request, response) => {
        pending = { round: response.locals.round, finish: { autoParse: true, prefix: '<think>', suffix: '</think>', trimSpaces: true, replyBias: '' } };
        noteReplyText(pending, '<think>Who is it?</think>Hi');
        await written.promise;
        await generateTurn(request, response);
    });
    await new Promise(resolve => roundEvents.on('changed', () => round.current.written && resolve(undefined)));
    const { mes, extra } = /** @type {any} */ (round.current.written)();
    assert.deepEqual([mes, extra.reasoning], ['Hi', 'Who is it?']);
    written.resolve(undefined);
    await round.accepting();
    assert.deepEqual((await sessionPath(store, owner, session)).map(message => message.mes), ['Hello.']);
    (await nextAsked()).answer('Ada speaks.');
    await round.done;
    assert.equal(round.error, null);
    assert.deepEqual((await sessionPath(store, owner, session)).map(message => message.mes), ['Hello.', 'Ada speaks.']);
});

test('the message is stored and accepted before anything the reply needs, and stays when that fails', async () => {
    const owner = await newChat({ members: ['Ada'] });
    const session = newSessionKey();
    const { history } = await at(owner);
    const context = { user: { handle: 'u', directories: /** @type {any} */ (directories) }, session, actsFor: session, device: null, chat: null };
    const model = Promise.withResolvers();
    const round = startReply(context, { history, type: 'normal', at: null, message: { text: 'Hello.', sendKey: randomUUID() } }, async (_request, response) => {
        await model.promise;
        response.status(400).send({ error: { message: 'No prompt.' } });
    });
    await round.accepting();
    const [sent, ...others] = await sessionPath(store, owner, session);
    assert.deepEqual([sent.mes, others], ['Hello.', []]);
    assert.equal(round.current.after, sent.node_id);
    assert.equal(round.over, false);
    model.resolve(undefined);
    await round.done;
    assert.equal(round.error, 'No prompt.');
    round.dismiss();

    const [unattributed] = await seedMessages(store, owner, sent.node_id, [{ name: 'Ada', is_user: false, mes: 'By the deleted.', speaker: '999999', send_date: 1, extra: {} }], { session });
    const refused = startReply(context, { history, type: 'normal', at: unattributed, speaker: '999999', message: { text: 'Who are you?', sendKey: randomUUID() } }, generateTurn);
    await refused.done;
    assert.match(refused.error ?? '', /not found/);
    assert.equal((await sessionPath(store, owner, session)).at(-1)?.mes, 'Who are you?');
    refused.dismiss();
});

test('a reply that fails says why until it is dismissed', async () => {
    const owner = await newChat({ members: ['Ada'] });
    const session = newSessionKey();
    const context = { user: { handle: 'u', directories: /** @type {any} */ (directories) }, session, actsFor: session, device: null, chat: null };
    const round = startReply(context, { history: (await at(owner)).history, type: 'normal', at: null }, async (_request, response) => void response.status(500).send({ error: { message: 'Out of memory.' } }));
    await round.done;
    assert.deepEqual(failedRounds('u').filter(each => each === round).map(each => each.error), ['Out of memory.']);
    round.dismiss();
    assert.ok(!failedRounds('u').includes(round));
});

test('automatic replies go on by themselves until the user stops one', async () => {
    const owner = await newChat({ members: ['Ada', 'Bo'], delay: 0 });
    const session = newSessionKey();
    await seedMessages(store, owner, null, [{ name: 'Tester', is_user: true, mes: 'Talk.', send_date: 1, extra: {} }], { session });
    const tree = /** @type {bigint} */ (await treeOf(store, owner));
    startAutomatic(
        { user: { handle: 'u', directories: /** @type {any} */ (directories) }, session, device: null, tree, at: null },
        generateTurn,
        () => assert.fail('it was stopped, not ended'),
    );
    (await nextAsked()).answer('Ada speaks.');
    (await nextAsked()).answer('Bo speaks.');
    (await nextAsked()).answer('Ada again.');
    await nextAsked();
    const [round] = runningRounds('u');
    assert.equal(round.session, session);
    assert.equal(await isAutomatic(store.chats, session), true);
    await stopRound(round.id, 'u');
    await round.done;
    assert.equal(await isAutomatic(store.chats, session), false);
    assert.deepEqual(
        (await sessionPath(store, owner, session)).map((message) => message.mes),
        ['Talk.', 'Ada speaks.', 'Bo speaks.', 'Ada again.'],
    );
});

test('automatic replies end after one fails, and wait while the tab is elsewhere', async () => {
    const owner = await newChat({ members: ['Ada', 'Bo'], delay: 0 });
    const session = newSessionKey();
    const [talk] = await seedMessages(
        store,
        owner,
        null,
        [{ name: 'Tester', is_user: true, mes: 'Talk.', send_date: 1, extra: {} }],
        { session },
    );
    const tree = /** @type {bigint} */ (await treeOf(store, owner));
    const automatic = {
        user: { handle: 'u', directories: /** @type {any} */ (directories) },
        session,
        device: null,
        tree,
        at: (await store.chats.messageIds([talk]))[0],
    };
    let asks = 0;
    await new Promise(resolve => startAutomatic(automatic, async (_request, response) => {
        asks++;
        response.status(500).send({ error: { message: 'No.' } });
    }, () => resolve(undefined)));
    assert.equal(asks, 1);
    assert.equal(await isAutomatic(store.chats, session), false);

    await seedMessages(
        store,
        owner,
        null,
        [{ name: 'Tester', is_user: true, mes: 'Another line from the same start.', send_date: 1, extra: {} }],
        { session },
    );
    startAutomatic(
        automatic,
        async () => void asks++,
        () => {},
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    stopAutomatic(session);
    assert.equal(asks, 1);
});

/** A tab that asks a query. @returns {import('@st/server-ui').QueryContext} */
function asker(signal = new AbortController().signal) {
    const session = newSessionKey();
    const by = { handle: 'u', directories: /** @type {any} */ (directories) };
    return { user: by, tab: { user: by, session, actsFor: session, device: null, chat: null }, signal };
}

test('a quiet reply is given to who asked, or why there is none, and is stopped if they leave', async () => {
    const { history } = await at(await newChat({ members: ['Ada'] }));
    const ask = (/** @type {AbortSignal} */ signal, generate = generateTurn) =>
        quietReply(asker(signal), { history, at: null, prompt: 'Sum it up.' }, generate);
    const { signal } = new AbortController();
    const said = ask(signal);
    const one = await nextAsked();
    assert.match(one.prompt, /Sum it up\./);
    one.answer('All is well.');
    assert.equal((await said).trim(), 'All is well.');

    const failing = ask(signal, async (_request, response) => void response.status(500).send({ error: { message: 'Out of memory.' } }));
    await assert.rejects(failing, { message: 'Out of memory.' });

    const page = new AbortController();
    const left = ask(page.signal);
    const unread = await nextAsked();
    page.abort();
    await unread.gone;
    await left;
});

test('the next prompt among several is one person\'s, whom a turn would choose', async () => {
    const promptOf = async (/** @type {Awaited<ReturnType<typeof newChat>>} */ chat, /** @type {Record<string, unknown>} */ body = {}) => {
        const { history } = await at(chat);
        const request = promptRequest(asker(), { history, at: null });
        Object.assign(request.body, body);
        return String((await promptNow(/** @type {any} */ (request))).rawPrompt);
    };
    const first = await promptOf(await newChat({ muted: ['Ada'] }));
    assert.match(first, /Bo is described\./);
    assert.ok(first.endsWith('Bo:'), first);

    const named = await promptOf(await newChat({ choosing: 'natural' }), { message: { text: 'What do you think, Cy?' } });
    assert.ok(named.endsWith('Cy:'), named);

    // Nobody replies by themselves to what is sent, but the user can ask somebody.
    const manual = await promptOf(await newChat({ choosing: 'manual' }), { message: { text: 'Hello.' } });
    assert.ok(manual.endsWith('Ada:'), manual);

    const asked = await promptOf(await newChat(), { speaker: String(ids.Cy) });
    assert.ok(asked.endsWith('Cy:'), asked);
});

test('the user\'s next message goes with what they typed, whether a page is there or not', async () => {
    const owner = await newChat({ members: ['Ada'] });
    const session = newSessionKey();
    const [last] = await seedMessages(store, owner, null, [{ name: 'Tester', is_user: true, mes: 'Hello.', send_date: 1, extra: {} }], { session });
    const tree = /** @type {bigint} */ (await treeOf(store, owner));
    const { history } = await at(owner);
    const context = { user: { handle: 'u', directories: /** @type {any} */ (directories) }, session, actsFor: session, device: null, chat: null };
    const ask = (/** @type {import('./rounds.js').Generate} */ generate = generateTurn) => startReply(context, { history, type: 'impersonate', at: last }, generate);
    const draft = async () => store.chats.draftOf(await store.chats.endOwner({ tree, actor: { user: 'u', session } }));
    /** @type {unknown[]} */
    const typed = [];
    const note = (/** @type {unknown} */ round) => void typed.push(round);
    roundEvents.on('typed', note);

    const first = ask();
    (await nextAsked()).answer(' I wave.\n');
    await first.done;
    assert.deepEqual([first.error, await draft(), typed], [null, 'I wave.', [first]]);

    const second = ask();
    (await nextAsked()).answer('Then I sit.');
    await second.done;
    assert.equal(await draft(), 'I wave. Then I sit.');
    assert.deepEqual((await sessionPath(store, owner, session)).map(message => message.mes), ['Hello.']);

    const empty = ask();
    (await nextAsked()).answer('');
    await empty.done;
    assert.equal(empty.error, 'The model wrote nothing.');
    empty.dismiss();

    const failing = ask(async (_request, response) => void response.status(500).send({ error: { message: 'Out of memory.' } }));
    await failing.done;
    assert.equal(failing.error, 'Out of memory.');
    failing.dismiss();

    // Stopped, it leaves what there is.
    const begun = Promise.withResolvers();
    const stopped = ask(async (_request, response) => {
        const unstored = unstoredReply({ autoParse: false, prefix: '', suffix: '', trimSpaces: false });
        /** @type {any} */ (response).locals.round.unstored(() => unstoredText(unstored));
        noteReplyText(unstored, 'I stand');
        begun.resolve(undefined);
        await response.locals.generationStop.settled;
        response.end();
    });
    await begun.promise;
    void stopRound(stopped.id, 'u');
    stopped.current.entry.settle();
    await stopped.done;
    assert.deepEqual([stopped.error, await draft()], [null, 'I wave. Then I sit. I stand']);
    assert.deepEqual(typed, [first, second, stopped]);
    roundEvents.off('typed', note);
});
