import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import http from 'node:http';

import { MESSAGES_VIEW } from '../packages/features/chats/protocol.ts';
import { replyAtEnd } from '../packages/features/chats/page/rows.ts';
import { RUNNING_VIEW } from '../packages/features/replies/protocol.ts';
import { uiWindow } from './util/ui-window.js';

// Messages sent while a reply is generated, as pages send them to the real server, with a model that writes when told to.

/** @type {any} */
let user;
/** @type {any} */
let ui;
/** @type {any} */
let owner;
let previousDataRoot;
/** @type {Record<string, string>} */
const people = {};

/**
 * A reply the model was asked for. `write` adds to it, `end` ends it, `fail` breaks the connection, `gone` settles when
 * nobody reads it any longer.
 * @typedef {{ prompt: string, write(text: string): void, end(text?: string): void, fail(): void, gone: Promise<void> }} Asked
 */
/** @type {Asked[]} */
const asked = [];
/** @type {((one: Asked) => void)[]} */
const takers = [];
/** Until when the server answers nothing. */
let ready = Promise.resolve();
/** @type {(() => void)[]} */
let onProps = [];

const model = http.createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', async () => {
        const path = String(request.url);
        if (path !== '/completion') {
            for (const told of onProps.splice(0)) told();
            await ready;
            response.setHeader('Content-Type', 'application/json');
            if (path === '/props') return response.end(JSON.stringify({ model_path: '/m.gguf', build_info: 'b1', default_generation_settings: { n_ctx: 4096 } }));
            return response.end(JSON.stringify(path === '/tokenize' ? { tokens: [1, 2, 3] } : { data: [] }));
        }
        const event = (/** @type {object} */ data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
        const one = {
            prompt: JSON.parse(raw).prompt,
            write: (/** @type {string} */ content) => void event({ content, stop: false }),
            end(content = '') {
                event({ content, stop: true });
                response.end();
            },
            fail: () => void response.destroy(),
            gone: new Promise(resolve => response.once('close', () => resolve(undefined))),
        };
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.flushHeaders();
        const taker = takers.shift();
        if (taker) taker(one);
        else asked.push(one);
    });
});
/** @returns {Promise<Asked>} */
const nextAsked = () => new Promise(resolve => {
    const already = asked.shift();
    if (already) resolve(already);
    else takers.push(resolve);
});

beforeAll(async () => {
    // Before the store opens: it follows the stores opened after it.
    ({ ui } = await import('../src/ui-wiring.js'));
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-send-during-reply-test-');
    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = user.dataRoot;
    owner = { handle: user.store.handle, directories: user.directories };
    const { openSettingsDocument } = await import('../src/settings-document.js');
    await openSettingsDocument(user.directories, owner.handle);
    for (const name of ['Ada', 'Bo']) {
        const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name} is described.` } };
        people[name] = String((await user.store.lib.writeCard({ avatar: `${name}.png` }, JSON.stringify(card))).id);
    }
    await new Promise(resolve => model.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { writeAllSettings } = await import('../src/settings-store.js');
    writeAllSettings(user.directories, {
        main_api: 'textgenerationwebui',
        power_user: { reasoning: { auto_parse: true, prefix: '<think>', suffix: '</think>' } },
        textgenerationwebui_settings: { type: 'llamacpp', streaming: true, server_urls: { llamacpp: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (model.address()).port}` } },
    });
});

beforeEach(() => {
    asked.length = 0;
    takers.length = 0;
});

afterAll(async () => {
    for (const tab of tabs.splice(0)) await tab.close();
    model.closeAllConnections();
    model.close();
    globalThis.DATA_ROOT = previousDataRoot;
    await user.close();
});

/** @type {{ close(): Promise<void> }[]} */
const tabs = [];

/**
 * A page with one tab.
 * @param {{ session?: string, history?: string, at?: string | null }} [o] the line it opens
 */
async function tab({ session = randomUUID(), history, at } = {}) {
    const window = await uiWindow(ui, owner, session);
    const act = async (/** @type {string} */ type, /** @type {unknown} */ payload) => {
        const answer = await window.act(type, payload);
        if (!answer.ok) throw new Error(answer.error);
        return answer.outcome;
    };
    if (history !== undefined && at !== undefined) await act('chats.open', { history, at });
    await act('window.sync', { held: {}, kept: {}, sessions: { [session]: { views: [MESSAGES_VIEW, RUNNING_VIEW], ...(history ? { chat: history } : {}) } } });
    const line = () => window.view(MESSAGES_VIEW);
    const shown = {
        session, act, close: window.close,
        history: () => line().history,
        /** @returns {any[]} */
        messages: () => (line() ? [...line().blocks.flatMap((/** @type {any} */ block) => block.messages), ...line().end] : []),
        says: () => shown.messages().map(({ text }) => text),
        /** @returns {any[]} */
        running: () => window.view(RUNNING_VIEW).rounds,
        async until(/** @type {() => unknown} */ is) {
            while (!is()) await window.pushed();
        },
        /** Until the line says that, and nothing is being written. */
        settled: (/** @type {string[]} */ ...said) => shown.until(() => shown.running().length === 0 && JSON.stringify(shown.says()) === JSON.stringify(said)),
        text: (/** @type {string} */ said) => shown.until(() => shown.running().some(({ text }) => text === said)),
        /** What a page asks for as it sends `text`. */
        sending(/** @type {string} */ text) {
            const messages = shown.messages();
            const end = replyAtEnd({ at: line().at, messages, replies: shown.running() });
            const isInPlace = end !== null && !end.hasText && ['swipe', 'regenerate'].includes(end.reply.type);
            const last = isInPlace ? messages[end.above - 1] : messages.at(-1);
            return {
                history: line().history, type: 'normal', at: last?.message ?? null, message: { text, sendKey: randomUUID() },
                ...(end ? { during: { round: end.reply.id, turn: end.reply.turn, hadText: end.hasText } } : {}),
            };
        },
        send: (/** @type {string} */ text, /** @type {object} */ more = {}) => act('replies.start', { ...shown.sending(text), ...more }),
        ask: (/** @type {string} */ type) => act('replies.start', { history: line().history, type, at: line().at }),
        stop: async () => { for (const { id } of shown.running()) await act('replies.stop', { round: id }); },
    };
    tabs.push(shown);
    return shown;
}

let starts = 0;
/** At a start of its own, where everyone replies in order. */
async function chatWith(/** @type {string[]} */ ...names) {
    const { statementKey } = await import('../src/held.js');
    const shown = await tab();
    const stated = Object.entries({ 'replies/choosing': 'list', 'replies/automatic_delay': ++starts }).map(([equals, value]) => ({ set: { key: 'name', equals }, aspect: 'value', value }));
    await shown.act('chats.start', {
        people: names.map(name => ({ character: people[name] })),
        hold: Object.fromEntries(stated.map(statement => [statementKey(statement), statement])),
    });
    await shown.until(() => shown.messages());
    return shown;
}

/** A chat where the first reply was asked for and `text` of it has come. */
async function writing(/** @type {string} */ text, names = ['Ada']) {
    const shown = await chatWith(...names);
    await shown.send('One.');
    const first = await nextAsked();
    if (text !== '') {
        first.write(text);
        await shown.text(text);
    }
    return { shown, first };
}

/** How many versions each message of the line has. */
const counts = (/** @type {Awaited<ReturnType<typeof tab>>} */ shown) => shown.messages().map(({ count }) => count);

test('sent before anything of the reply: one reply reads both, and the prompt only gets longer', async () => {
    const { shown, first } = await writing('');
    const { roundEvents, runningRounds } = await import('../src/rounds.js');
    const [dropped] = runningRounds(owner.handle);
    /** @type {unknown[]} */
    const stopped = [];
    const note = (/** @type {unknown} */ round) => void stopped.push(round);
    roundEvents.on('stopped', note);
    await shown.send('Two.');
    expect(shown.says()).toEqual(['One.', 'Two.']);
    await first.gone;
    await dropped.done;
    roundEvents.off('stopped', note);
    // Either would end replies that go on by themselves.
    expect([dropped.failed, stopped]).toEqual([false, []]);
    const second = await nextAsked();
    expect(shown.running()).toMatchObject([{ after: shown.messages()[1].message, text: null }]);
    const said = first.prompt.slice(0, first.prompt.indexOf('One.') + 4);
    expect(second.prompt.startsWith(said)).toBe(true);
    expect(second.prompt).toContain('Two.');
    second.end('Both.');
    await shown.settled('One.', 'Two.', 'Both.');
    expect(counts(shown)).toEqual([1, 1, 1]);
    expect(asked).toEqual([]);
});

test('sent while the prompt is being built, the model is asked once', async () => {
    const answers = Promise.withResolvers();
    ready = answers.promise;
    const building = new Promise(resolve => onProps.push(() => resolve(undefined)));
    const shown = await chatWith('Ada');
    await shown.send('One.');
    await building;
    await shown.send('Two.');
    await shown.send('Three.');
    answers.resolve(undefined);
    const only = await nextAsked();
    expect(only.prompt).toMatch(/One\.[^]*Two\.[^]*Three\./);
    only.end('All.');
    await shown.settled('One.', 'Two.', 'Three.', 'All.');
    expect(asked).toEqual([]);
});

test('sent after text has come: it goes under the reply, which is finished first', async () => {
    const { shown, first } = await writing('Once');
    await shown.send('Two.');
    expect(shown.says()).toEqual(['One.', 'Once', 'Two.']);
    expect(shown.running()).toMatchObject([{ into: shown.messages()[1].message, text: 'Once' }]);
    first.write(' upon');
    await shown.text('Once upon');
    await shown.send('Three.');
    expect(shown.running()).toHaveLength(1);
    expect(asked).toEqual([]);
    first.end(' a time.');
    const second = await nextAsked();
    expect(second.prompt).toMatch(/Once upon a time\.[^]*Two\.[^]*Three\./);
    expect(shown.says()).toEqual(['One.', 'Once upon a time.', 'Two.', 'Three.']);
    second.end('Yes.');
    await shown.settled('One.', 'Once upon a time.', 'Two.', 'Three.', 'Yes.');
    expect(counts(shown)).toEqual([1, 1, 1, 1, 1]);
    expect(asked).toEqual([]);
});

test('stopped then, what was written and the message stay, and nobody replies until something is sent', async () => {
    const { shown, first } = await writing('Once');
    await shown.send('Two.');
    first.write(' upon');
    await shown.text('Once upon');
    await shown.stop();
    await first.gone;
    await shown.settled('One.', 'Once upon', 'Two.');
    expect(asked).toEqual([]);
    expect(takers).toEqual([]);
    await shown.send('Three.');
    const second = await nextAsked();
    expect(second.prompt).toMatch(/Once upon[^]*Two\.[^]*Three\./);
    second.end('Yes.');
    await shown.settled('One.', 'Once upon', 'Two.', 'Three.', 'Yes.');
});

test('it goes where the page showed it, whatever came meanwhile', async () => {
    const early = await writing('');
    const unseen = early.shown.sending('Two.');
    early.first.write('Once');
    await early.shown.text('Once');
    await early.shown.act('replies.start', unseen);
    await early.first.gone;
    (await nextAsked()).end('Both.');
    await early.shown.settled('One.', 'Two.', 'Both.');
    expect(counts(early.shown)).toEqual([1, 1, 1]);

    const late = await writing('Once');
    const seen = late.shown.sending('Two.');
    late.first.end(' upon a time.');
    await late.shown.settled('One.', 'Once upon a time.');
    await late.shown.act('replies.start', seen);
    (await nextAsked()).end('Yes.');
    await late.shown.settled('One.', 'Once upon a time.', 'Two.', 'Yes.');
    expect(counts(late.shown)).toEqual([1, 1, 1, 1]);
});

test('a reply that breaks off keeps what came, and what was said under it is replied to', async () => {
    const { shown, first } = await writing('Once');
    await shown.send('Two.');
    first.write(' upon');
    await shown.text('Once upon');
    first.fail();
    const second = await nextAsked();
    expect(second.prompt).toMatch(/Once upon[^]*Two\./);
    second.end('Yes.');
    await shown.settled('One.', 'Once upon', 'Two.', 'Yes.');
});

test('reasoning alone is nothing of the reply yet', async () => {
    const { shown, first } = await writing('');
    first.write('<think>Who is this');
    await shown.until(() => shown.running().some(({ reasoning }) => reasoning === 'Who is this'));
    await shown.send('Two.');
    await first.gone;
    const second = await nextAsked();
    second.end('<think>Ah.</think>Both.');
    await shown.settled('One.', 'Two.', 'Both.');
    expect(shown.messages()[2].extra.reasoning).toBe('Ah.');
});

test('with several to reply, those whose turn it wasn\'t yet wait for the message', async () => {
    const { shown, first } = await writing('Ada speaks', ['Ada', 'Bo']);
    expect(shown.running()).toMatchObject([{ speaker: { name: 'Ada' }, waiting: [people.Bo] }]);
    await shown.send('Two.');
    first.end('.');
    for (const said of ['Ada again.', 'Bo speaks.']) {
        const next = await nextAsked();
        expect(next.prompt).toMatch(/Ada speaks\.[^]*Two\./);
        next.end(said);
    }
    await shown.settled('One.', 'Ada speaks.', 'Two.', 'Ada again.', 'Bo speaks.');
    expect(shown.messages().map(({ speaker }) => speaker)).toEqual(['nobody', people.Ada, 'nobody', people.Ada, people.Bo]);
});

test('sent before anything of the second of several replies: it goes under the first', async () => {
    const { shown, first } = await writing('', ['Ada', 'Bo']);
    first.end('Ada speaks.');
    const second = await nextAsked();
    await shown.until(() => shown.running().some(({ turn }) => turn === 1) && shown.says().includes('Ada speaks.'));
    await shown.send('Two.');
    await second.gone;
    (await nextAsked()).end('Ada again.');
    (await nextAsked()).end('Bo speaks.');
    await shown.settled('One.', 'Ada speaks.', 'Two.', 'Ada again.', 'Bo speaks.');
    expect(counts(shown)).toEqual([1, 1, 1, 1, 1]);
});

test('whom the user asked replies to what they add, too', async () => {
    const shown = await chatWith('Ada', 'Bo');
    await shown.send('One.', { speaker: people.Bo });
    const first = await nextAsked();
    await shown.send('Two.');
    await first.gone;
    (await nextAsked()).end('Bo speaks.');
    await shown.settled('One.', 'Two.', 'Bo speaks.');
    expect(shown.messages()[2].speaker).toBe(people.Bo);
    expect(asked).toEqual([]);
});

test('during another version: with text it goes under that one, without it where that one was to go', async () => {
    const { shown, first } = await writing('');
    first.end('Old.');
    await shown.settled('One.', 'Old.');
    await shown.ask('swipe');
    const second = await nextAsked();
    second.write('New');
    await shown.text('New');
    await shown.send('Two.');
    second.end('er.');
    const third = await nextAsked();
    expect(third.prompt).toMatch(/Newer\.[^]*Two\./);
    expect(third.prompt).not.toContain('Old.');
    third.end('Yes.');
    await shown.settled('One.', 'Newer.', 'Two.', 'Yes.');
    expect(counts(shown)).toEqual([1, 2, 1, 1]);

    await shown.ask('regenerate');
    const fourth = await nextAsked();
    await shown.send('Three.');
    await fourth.gone;
    (await nextAsked()).end('Fine.');
    await shown.settled('One.', 'Newer.', 'Two.', 'Three.', 'Fine.');
});

test('a reply that ends like another version becomes that one, and the message stays under it', async () => {
    const { shown, first } = await writing('');
    first.end('Same.');
    await shown.settled('One.', 'Same.');
    const { message: old } = shown.messages()[1];
    await shown.ask('swipe');
    const second = await nextAsked();
    second.write('Sa');
    await shown.text('Sa');
    await shown.send('Two.');
    second.end('me.');
    (await nextAsked()).end('Yes.');
    await shown.settled('One.', 'Same.', 'Two.', 'Yes.');
    expect(shown.messages()[1]).toMatchObject({ message: old, count: 1 });
});

test('during a continuation it goes under what is continued', async () => {
    const { shown, first } = await writing('');
    first.end('Once');
    await shown.settled('One.', 'Once');
    await shown.ask('continue');
    const second = await nextAsked();
    second.write(' upon');
    await shown.text('Once upon');
    await shown.send('Two.');
    second.end(' a time.');
    (await nextAsked()).end('Yes.');
    await shown.settled('One.', 'Once upon a time.', 'Two.', 'Yes.');

    await shown.ask('continue');
    const unread = await nextAsked();
    await shown.send('Three.');
    await unread.gone;
    (await nextAsked()).end('Fine.');
    await shown.settled('One.', 'Once upon a time.', 'Two.', 'Yes.', 'Three.', 'Fine.');
});

test('another device at the same place sends under the same reply', async () => {
    const { shown, first } = await writing('Once');
    const other = await tab({ history: shown.history(), at: shown.messages()[0].message });
    await other.text('Once');
    const seen = other.sending('Three.');
    await shown.send('Two.');
    await other.act('replies.start', seen);
    expect(other.says()).toEqual(['One.', 'Once', 'Two.', 'Three.']);
    first.write(' upon');
    await other.text('Once upon');
    first.end('.');
    const second = await nextAsked();
    expect(second.prompt).toMatch(/Once upon\.[^]*Two\.[^]*Three\./);
    second.end('Yes.');
    await other.settled('One.', 'Once upon.', 'Two.', 'Three.', 'Yes.');
    expect(asked).toEqual([]);
});

test('another device that sends before anything was written takes part in the one reply', async () => {
    const { shown, first } = await writing('');
    const other = await tab({ history: shown.history(), at: shown.messages()[0].message });
    await other.until(() => other.running().length === 1);
    await other.send('Two.');
    await first.gone;
    (await nextAsked()).end('Both.');
    await other.settled('One.', 'Two.', 'Both.');
    expect(asked).toEqual([]);
});

test('replies on other lines go on', async () => {
    const { shown, first } = await writing('');
    first.end('Old.');
    await shown.settled('One.', 'Old.');
    const other = await tab({ history: shown.history(), at: shown.messages()[0].message });
    await other.until(() => other.messages().length > 0);
    const elsewhere = other.act('replies.start', { history: shown.history(), type: 'normal', at: shown.messages()[0].message, message: { text: 'Aside.', sendKey: randomUUID() } });
    await elsewhere;
    const aside = await nextAsked();
    await shown.send('Two.');
    const second = await nextAsked();
    aside.write('Hm');
    await other.text('Hm');
    await shown.send('Three.');
    await second.gone;
    aside.end('.');
    await other.settled('One.', 'Aside.', 'Hm.');
    (await nextAsked()).end('Yes.');
    await shown.settled('One.', 'Old.', 'Two.', 'Three.', 'Yes.');
});

test('a page that comes back finds all of it as it was left', async () => {
    const { shown, first } = await writing('Once');
    await shown.send('Two.');
    first.write(' upon');
    await shown.text('Once upon');
    const { session } = shown;
    const history = shown.history();
    await shown.close();
    const back = await tab({ session, history });
    await back.until(() => back.running().length === 1);
    expect(back.says()).toEqual(['One.', 'Once', 'Two.']);
    expect(back.running()).toMatchObject([{ into: back.messages()[1].message, text: 'Once upon' }]);
    first.end('.');
    (await nextAsked()).end('Yes.');
    await back.settled('One.', 'Once upon.', 'Two.', 'Yes.');
});

test('a message deleted before its turn isn\'t replied to, and the next one goes under the reply', async () => {
    const { shown, first } = await writing('Once');
    await shown.send('Two.');
    const history = shown.history();
    await shown.act('messages.delete', { history, message: shown.messages()[2].message, what: 'swipe' });
    await shown.until(() => shown.messages().length === 2);
    await shown.send('Three.');
    expect(shown.says()).toEqual(['One.', 'Once', 'Three.']);
    await shown.act('messages.delete', { history, message: shown.messages()[2].message, what: 'swipe' });
    first.end('.');
    await shown.settled('One.', 'Once.');
    expect(asked).toEqual([]);
});
