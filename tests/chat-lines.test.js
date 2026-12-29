import { test, expect, beforeAll, afterAll } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { BOX_VIEW, EDITS_VIEW, MESSAGES_VIEW } from '../packages/features/chats/protocol.ts';
import { getStringHash } from '../src/hash-utils.js';
import { windowCopy } from './util/ui-window.js';

// The line a tab shows, as windows get it from the real server: always what a full reread gives, and never sent twice.

/* global BigInt */

/** @type {any} */
let user;
/** @type {any} */
let ui;
/** @type {any} */
let owner;
let previousDataRoot;
/** @type {string} */
let mira;

beforeAll(async () => {
    // Before the store opens: it follows the stores opened after it.
    ({ ui } = await import('../src/ui-wiring.js'));
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-chat-lines-test-');
    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = user.dataRoot;
    const { openSettingsDocument } = await import('../src/settings-document.js');
    owner = { handle: user.store.handle, directories: user.directories };
    await openSettingsDocument(user.directories, owner.handle);
    const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Mira', description: 'x', first_mes: 'Oh, {{user}}.' } };
    mira = String((await user.store.lib.writeCard({ avatar: 'Mira.png' }, JSON.stringify(card))).id);
});

afterAll(async () => {
    for (const each of windows.splice(0)) each.close();
    globalThis.DATA_ROOT = previousDataRoot;
    await user.close();
});

/** @type {{ close(): void }[]} */
const windows = [];

/** What a device has of kept entities: `told` is how it says so to a server that doesn't know. */
function device() {
    /** @type {Map<string, string>} */
    const hashes = new Map();
    /** @type {Map<string, Record<string, string>>} */
    const inside = new Map();
    /** @type {Map<string, any>} */
    const entities = new Map();
    return {
        entities,
        /** @param {any} push @param {Map<string, any>} shown the page's entities with it */
        got(push, shown) {
            const kept = push.entities.filter((/** @type {any} */ change) => 'w' in change);
            for (const { k, h } of kept) {
                hashes.set(k, h);
                entities.set(k, shown.get(k));
            }
            for (const { k, w, v } of kept) {
                if (w !== 1) continue;
                const names = v ? v.messages.map((/** @type {any} */ ref) => Object.values(ref)[0]) : Object.keys(inside.get(k) ?? {});
                inside.set(k, Object.fromEntries(names.map((/** @type {string} */ name) => [name, hashes.get(name)])));
            }
        },
        told() {
            const whole = [...inside].filter(([, names]) => Object.entries(names).every(([name, hash]) => hashes.get(name) === hash));
            const covered = new Set(whole.flatMap(([, names]) => Object.keys(names)));
            return Object.fromEntries([
                ...whole.map(([key]) => [key, hashes.get(key)]),
                ...[...hashes].filter(([key]) => !inside.has(key) && !covered.has(key)),
            ]);
        },
    };
}

/**
 * A page with one tab. While its `line` isn't `open`, the server waits for `gate` before it reads more.
 * @param {{ history?: string, session?: string, has?: ReturnType<typeof device> }} [o] `history`: the chat it comes back to
 */
async function page({ history, session = randomUUID(), has = device() } = {}) {
    const views = [MESSAGES_VIEW, BOX_VIEW, EDITS_VIEW];
    const copy = windowCopy();
    for (const [key, entity] of has.entities) copy.entities.set(key, entity);
    /** @type {any[]} */
    const pushes = [];
    const line = { open: () => true, gate: Promise.resolve() };
    const connection = ui.connect(owner, session, null, {
        push(/** @type {any} */ sent) {
            const push = JSON.parse(JSON.stringify(sent));
            pushes.push(push);
            copy.apply(push);
            has.got(push, copy.entities);
        },
        room: () => (line.open() ? Promise.resolve() : line.gate),
    });
    connection.attach(session);
    const act = async (/** @type {string} */ type, /** @type {unknown} */ payload) => {
        const answer = await connection.act({ session, type, payload });
        if (!answer.ok) throw new Error(answer.error);
        return answer.outcome;
    };
    await act('window.sync', { held: {}, kept: has.told(), sessions: { [session]: { views, ...(history ? { chat: history } : {}) } } });
    const view = (/** @type {string} */ key) => copy.entities.get(`${session} ${key}`)?.value;
    const shown = {
        session, has, line, pushes, act, view,
        messages: () => messagesOf(view(MESSAGES_VIEW)),
        /** Until `is` holds. */
        async until(/** @type {() => unknown} */ is) {
            for (let tries = 0; !is(); tries++) {
                if (tries > 800) throw new Error('it never came');
                await new Promise(resolve => setTimeout(resolve, 5));
            }
        },
        whole: () => shown.until(() => view(MESSAGES_VIEW)?.more === false),
        /** Ids of the messages sent since the last call. */
        sent() {
            const changes = pushes.splice(0).flatMap(push => push.entities);
            return changes.filter(change => change.k.startsWith('message:')).map(change => change.v.message);
        },
        close: () => connection.close(),
    };
    windows.push(shown);
    return shown;
}

/** @param {any} view as `MessagesView` */
function messagesOf(view) {
    return [...view.blocks.flatMap((/** @type {any} */ block) => block.messages), ...view.end]
        .map(message => ({ ...message, name: message.name ?? view.speakers[message.speaker].name }));
}

/**
 * The whole line up to `at`, read again.
 * @param {string} history
 * @param {string} at
 */
async function reread(history, at) {
    const { chatReads } = await import('../src/chats-reads.js');
    const reads = chatReads({ nameStylesFor: async () => ({ styles: {}, things: {} }) });
    /** @type {any[]} */
    const messages = [];
    /** @type {string | undefined} */
    let before;
    do {
        const part = /** @type {any} */ (await reads.read({ user: owner }, { history, at, limit: 200, ...(before ? { before } : {}) }));
        messages.push(...part.messages);
        before = part.next ?? undefined;
    } while (before);
    for (const { extra } of messages) for (const key of Object.keys(extra)) if (key.startsWith('token_count')) delete extra[key];
    return JSON.parse(JSON.stringify(messages.reverse()));
}

/** @param {Awaited<ReturnType<typeof page>>} shown */
async function expectReread(shown) {
    const { history, at } = shown.view(MESSAGES_VIEW);
    expect(shown.messages()).toEqual(await reread(history, at));
}

/**
 * A chat of `count` messages, shown whole.
 * @param {number} count
 */
async function chatOf(count) {
    const shown = await page();
    await shown.act('chats.start', { people: [{ character: mira }] });
    const { history } = shown.view(MESSAGES_VIEW);
    const messages = Array.from({ length: count }, (_, i) => (i % 2 ? { text: `reply ${i}`, as: 'character', speaker: mira } : { text: `message ${i}` }));
    const { messages: ids } = /** @type {any} */ (await shown.act('messages.add', { history, after: null, messages }));
    await shown.whole();
    shown.sent();
    return { shown, history, ids: /** @type {string[]} */ (ids) };
}

test('a start shows the greeting, with what its macros stand for', async () => {
    const shown = await page();
    await shown.act('chats.start', { people: [{ character: mira }] });
    const view = shown.view(MESSAGES_VIEW);
    expect(view).toMatchObject({ at: null, more: false, blocks: [], end: [{ message: null, text: 'Oh, {{user}}.', greeting: { speaker: mira } }] });
    expect(view.macros[0].values).toHaveProperty('{{user}}');
    expect(shown.view(BOX_VIEW)).toMatchObject({ history: view.history, text: '', includes: null });
});

test('the greeting beside a first message can be gone back to, and the line shown again without being sent', async () => {
    const { shown, history, ids } = await chatOf(60);
    await shown.act('messages.show', { history, to: { message: ids[0] }, side: 'before' });
    await shown.whole();
    expect(shown.messages()).toMatchObject([{ message: null, greeting: { speaker: mira } }]);
    await shown.act('chats.open', { history, at: ids[59] });
    await shown.whole();
    expect(shown.sent().filter(message => message !== null)).toEqual([]);
    await expectReread(shown);
});

test('what is typed is sent alone', async () => {
    const { shown, history, ids } = await chatOf(80);
    shown.pushes.length = 0;
    const type = (/** @type {string} */ text, /** @type {string} */ change) => shown.act('chats.draft', {
        history, owner: { message: ids.at(-1) }, text, change, changes: [{ from: text.length - 1, to: text.length - 1, insert: text.at(-1), deleted: '' }],
    });
    await type('H', 'p/1');
    await type('Hi', 'p/2');
    expect(shown.view(BOX_VIEW)).toMatchObject({ history, owner: { message: ids.at(-1) }, text: 'Hi', includes: 'p/2' });
    const changed = shown.pushes.flatMap(push => push.entities.map((/** @type {any} */ change) => change.k));
    expect(new Set(changed)).toEqual(new Set([`${shown.session} ${BOX_VIEW}`]));
});

test('a message added, edited or put between others is sent alone, however long the chat', async () => {
    const { shown, history, ids } = await chatOf(300);
    const { messages: [added] } = /** @type {any} */ (await shown.act('messages.add', { history, after: ids.at(-1), messages: [{ text: 'one more' }] }));
    expect(shown.sent()).toEqual([added]);
    await shown.act('messages.edit', { history, edits: [{ message: ids[20], text: 'other words' }] });
    expect(shown.sent()).toEqual([ids[20]]);
    const { messages: [between] } = /** @type {any} */ (await shown.act('messages.add', { history, after: ids[40], before: ids[41], messages: [{ text: 'between' }] }));
    expect(shown.sent()).toEqual([between]);
    await shown.act('messages.delete', { history, message: ids[60], last: ids[69], what: 'range' });
    expect(shown.sent()).toEqual([]);
    await expectReread(shown);
    expect(shown.messages()).toHaveLength(292);
});

test('a swipe or another line of the chat brings only the messages the page has not seen', async () => {
    const { shown, history, ids } = await chatOf(200);
    const other = await page();
    await other.act('chats.open', { history, at: ids[150] });
    await other.whole();
    other.sent();
    const { messages: added } = /** @type {any} */ (await other.act('messages.add', { history, after: ids[100], messages: [{ text: 'another way' }, { text: 'on it goes' }] }));
    await other.whole();
    // The message where the lines part doesn't change: only its replies are counted beside each other.
    expect(other.sent().filter(message => !added.includes(message))).toEqual([]);
    await expectReread(other);
    await other.act('messages.show', { history, to: { message: ids[101] } });
    await other.whole();
    const seen = new Set(other.messages().map(({ message }) => message));
    expect(seen.has(ids[101])).toBe(true);
    await expectReread(other);
    await shown.whole();
    await expectReread(shown);
});

test('renaming a character changes the name of its messages without sending them', async () => {
    const { shown } = await chatOf(60);
    const { lib } = user.store;
    const rename = (/** @type {string} */ name) => lib.writeCard(BigInt(mira), JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name,description: 'x', first_mes: 'Oh, {{user}}.' } }));
    await rename('Mirabel');
    await shown.until(() => shown.messages()[1].name === 'Mirabel');
    expect(shown.sent()).toEqual([]);
    await expectReread(shown);
    await rename('Mira');
});

test('a page that lost its connection halfway gets the newest messages first, then only the rest', async () => {
    const { history, ids } = await chatOf(400);
    const first = await page();
    let release = () => {};
    first.line.gate = new Promise(resolve => (release = () => resolve(undefined)));
    first.line.open = () => first.view(MESSAGES_VIEW) == null;
    const opened = first.act('chats.open', { history });
    await first.until(() => first.view(MESSAGES_VIEW));
    const had = first.sent();
    expect(had).toContain(ids.at(-1));
    expect(had.length).toBeLessThan(200);
    first.close();
    release();
    await opened.catch(() => {});

    const again = await page({ history, session: first.session, has: first.has });
    await again.whole();
    const rest = again.sent();
    expect(rest.filter(message => had.includes(message))).toEqual([]);
    expect(rest.length + had.length).toBe(ids.length);
    await expectReread(again);

    const later = await page({ history, session: first.session, has: again.has });
    await later.whole();
    expect(later.sent()).toEqual([]);
    await expectReread(later);
});

test('tokens are counted and links to lorebook entries found, and neither changes a message', async () => {
    const { lib } = user.store;
    const { shown, history, ids } = await chatOf(70);
    await lib.books.create('Places', { entries: { 0: { uid: 0, key: ['Harbor'], keysecondary: [], comment: 'Harbor', content: 'x', extensions: { names: ['Harbor'] } } } });
    const book = await lib.books.find('Places');
    await shown.act('chats.hold', { history, at: null, how: 'inPlace', set: { [`lorebook:${book.id}`]: true } });
    await shown.act('messages.edit', { history, edits: [{ message: ids[3], text: 'At the Harbor.' }, { message: ids[69], text: 'The Harbor again.' }], how: 'inPlace' });
    const notes = () => {
        const view = shown.view(MESSAGES_VIEW);
        const at = [...view.blocks.map((/** @type {any} */ block, /** @type {number} */ i) => [block.messages, view.notes.blocks[i]]), [view.end, view.notes.end]];
        return new Map(at.flatMap(([messages, of]) => messages.map((/** @type {any} */ { message }, /** @type {number} */ i) => [message, { tokens: of.tokens[i], links: of.links?.[i], entries: of.entries }])));
    };
    await shown.until(() => notes().get(ids[3])?.links && notes().get(ids[69])?.links);
    expect(notes().get(ids[3]).links).toMatchObject([[7, 13, expect.any(String)]]);
    const [[, , entry]] = notes().get(ids[69]).links;
    expect(notes().get(ids[69]).entries[entry]).toMatchObject({ world: String(book.id) });
    await shown.until(() => [...notes().values()].every(({ tokens }) => typeof tokens === 'number'));
    shown.sent();
    await shown.act('chats.hold', { history, at: null, how: 'inPlace', unset: [`lorebook:${book.id}`] });
    await shown.until(() => [...notes().values()].every(({ links }) => links === undefined));
    expect(shown.sent()).toEqual([]);
});

test('the words that set entries off come beside the messages, by the latest reply of the line that says so', async () => {
    const { chats } = user.store;
    const { shown, history, ids } = await chatOf(130);
    const text = 'The old lantern swung.';
    await shown.act('messages.edit', { history, edits: [{ message: ids[3], text }], how: 'inPlace' });
    /** Says of `reply` that these words of `ids[3]` each set off an entry for it. */
    const record = async (/** @type {string} */ reply, /** @type {string[]} */ ...words) => {
        const [id] = await chats.messageIds([reply]);
        const [content] = await chats.decoded([(await chats.stored([id])).get(id)]);
        const entries = words.map(word => ({
            ref: { book: '1', entry: '1' }, reason: 'key', via: [],
            keys: [{ key: word, in: [{ node: ids[3], of: getStringHash(text), spans: [[text.indexOf(word), text.indexOf(word) + word.length]] }] }],
        }));
        const { rejected } = await chats.editMessages({
            tree: BigInt(history), edits: [{ node_id: reply, content: { ...content, extra: { ...content.extra, activations: { entries, cut: [] } } } }],
            actor: { user: owner.handle },
        });
        expect(rejected).toEqual([]);
    };
    const words = () => {
        const { blocks, end, triggers } = shown.view(MESSAGES_VIEW);
        const at = [...blocks.map((/** @type {any} */ block, /** @type {number} */ i) => [block.messages, triggers.blocks[i]]), [end, triggers.end]];
        return at.flatMap(([messages, of]) => Object.entries(of?.words ?? {}).flatMap(([i, each]) =>
            each.map((/** @type {any} */ [from, to, reply, entries]) => [messages[Number(i)].message, text.slice(from, to), of.replies[reply], entries])));
    };
    await record(ids[69], 'old lantern', 'swung');
    await shown.until(() => words().length === 2);
    expect(words()).toEqual([[ids[3], 'old lantern', ids[69], [0]], [ids[3], 'swung', ids[69], [1]]]);
    expect(shown.messages().find((/** @type {any} */ { message }) => message === ids[69]).entriesUsed).toBe(2);
    shown.sent();

    await record(ids[129], 'lantern');
    await shown.until(() => words().length === 3);
    expect(words()).toEqual([[ids[3], 'old ', ids[69], [0]], [ids[3], 'lantern', ids[129], [0]], [ids[3], 'swung', ids[69], [1]]]);
    const changed = shown.pushes.flatMap(push => push.entities.map((/** @type {any} */ change) => change.k));
    expect(changed.filter(key => key.startsWith('triggers:'))).toHaveLength(1);
    expect(shown.sent()).toEqual([ids[129]]);

    await shown.act('messages.edit', { history, edits: [{ message: ids[3], text: `${text} It fell.` }], how: 'inPlace' });
    await shown.until(() => words().length === 0);
});

// Seeded LCG so failures are reproducible.
const generator = (/** @type {number} */ seed) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
};

/** @type {Set<string>} */
const did = new Set();

// ST_TEST_SEEDS: others to try, separated by commas.
const SEEDS = process.env.ST_TEST_SEEDS?.split(',').map(Number) ?? [2, 9, 31];

test.each(SEEDS)('two tabs and a page that keeps coming back show what a reread gives, whatever is done (seed %i)', async (seed) => {
    const random = generator(seed);
    const { shown: one, history } = await chatOf(90);
    const two = await page();
    await two.act('chats.open', { history });
    let three = await page();
    await three.act('chats.open', { history });
    const { listBin } = await import('../src/bin.js');
    const [FAILED, SKIPPED] = [Symbol('failed'), Symbol('skipped')];
    const pick = (/** @type {any[]} */ of) => of[Math.floor(random() * of.length)];
    for (let step = 0; step < 90; step++) {
        const by = pick([one, two]);
        await by.whole();
        const messages = by.messages();
        const kind = pick(['add', 'edit', 'edit', 'insert', 'swipe', 'show', 'range', 'range', 'swipeGone', 'restore', 'hide', 'back']);
        const how = pick(['inPlace', 'beside']);
        // Beside the first message is the greeting, which `messages.read` doesn't give.
        const swiped = messages.flatMap(({ count }, /** @type {number} */ i) => (i > 0 && count > 1 ? [i] : []));
        const index = ['show', 'swipeGone'].includes(kind) && swiped.length ? pick(swiped) : Math.floor(random() * messages.length);
        const message = messages[index].message;
        const texts = [{ text: `${kind} ${step}` }, ...(random() < 0.3 ? [{ text: `then ${step}` }] : [])];
        const done = await (async () => {
            if (kind === 'add') return by.act('messages.add', { history, after: messages.at(-1).message, messages: texts });
            if (kind === 'edit') return by.act('messages.edit', { history, edits: [{ message, text: `edited ${step}` }], how });
            if (kind === 'hide') return by.act('messages.edit', { history, edits: [{ message, hidden: random() < 0.5 }], how });
            if (kind === 'insert' && index > 0) return by.act('messages.add', { history, after: messages[index - 1].message, before: message, how, messages: [{ text: `insert ${step}` }] });
            if (kind === 'swipe') return by.act('messages.addSwipe', { history, beside: { message }, message: { text: `swipe ${step}` } });
            if (kind === 'show' && index > 0) return by.act('messages.show', { history, to: { message }, side: pick(['before', 'after']) });
            if (kind === 'back') return by.act('chats.step', { back: random() < 0.6 });
            const last = messages[Math.min(messages.length - 1, index + Math.floor(random() * 4))].message;
            if (kind === 'range' && messages.length > 30) return by.act('messages.delete', { history, message, last, what: kind, how });
            if (kind === 'swipeGone' && messages[index].count > 1) return by.act('messages.delete', { history, message, what: 'swipe', how });
            if (kind === 'restore') {
                const [newest] = await listBin(user.store, { after: null, limit: 1 });
                if (newest) return by.act('bin.restore', { thing: newest.thing });
            }
            return SKIPPED;
        })().catch(error => {
            // Such as stepping back at the first place, or a swipe where there is no other.
            if (error instanceof TypeError) throw error;
            return FAILED;
        });
        if (done !== FAILED && done !== SKIPPED) did.add(kind);
        if (random() < 0.3) {
            three.close();
            three = await page({ history, session: three.session, has: three.has });
        }
        for (const shown of [one, two, three]) {
            // At the start is only the greeting, which `messages.read` doesn't give.
            if (shown.view(MESSAGES_VIEW)?.history !== history || shown.view(MESSAGES_VIEW).at === null) {
                const { rows: [latest] } = await user.store.chats.ends({ of: { tree: BigInt(history) }, limit: 1 });
                await shown.act('chats.open', { history, at: latest.message.node_id });
            }
            // What another page did comes on its own.
            for (let tries = 0; ; tries++) {
                await shown.whole();
                const now = shown.messages();
                const { at } = shown.view(MESSAGES_VIEW);
                // At the start there is no line to read, only a greeting.
                const again = at === null
                    ? [expect.objectContaining({ message: null, greeting: { speaker: mira, id: 0 } })]
                    : await reread(history, at).catch(error => error);
                if (at === null ? now.length === 1 && now[0].greeting?.speaker === mira : isDeepStrictEqual(now, again)) break;
                if (tries === 100) expect({ step, kind, messages: now }).toEqual({ step, kind, messages: again });
                await new Promise(resolve => setTimeout(resolve, 5));
            }
        }
    }
}, 120_000);

test('of that, nothing was only refused', () => {
    expect([...did].sort()).toEqual(['add', 'back', 'edit', 'hide', 'insert', 'range', 'restore', 'show', 'swipe', 'swipeGone']);
});

test('a message is stored, shown and answered for while the model\'s server answers nothing', async () => {
    const { default: http } = await import('node:http');
    const { writeAllSettings } = await import('../src/settings-store.js');
    /** @type {string[]} */
    const asked = [];
    const { promise: ready, resolve: getReady } = Promise.withResolvers();
    const server = http.createServer(async (request, response) => {
        const path = String(request.url);
        asked.push(path);
        await ready;
        response.setHeader('Content-Type', 'application/json');
        if (path === '/props') return response.end(JSON.stringify({ model_path: '/m.gguf', build_info: 'b1', default_generation_settings: { n_ctx: 4096 } }));
        if (path === '/tokenize') return response.end(JSON.stringify({ tokens: [1, 2, 3] }));
        return response.end(JSON.stringify({ content: 'A reply.', stop: true }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    try {
        const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
        writeAllSettings(user.directories, {
            main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'llamacpp', streaming: false, server_urls: { llamacpp: `http://127.0.0.1:${port}` } },
        });
        const shown = await page();
        await shown.act('chats.start', { people: [{ character: mira }] });
        const { history, end: [{ greeting }] } = shown.view(MESSAGES_VIEW);
        const send = (/** @type {string} */ text, /** @type {string | null} */ at) => shown.act('replies.start', {
            history, type: 'normal', at, ...(at === null ? { greeting } : {}), message: { text, sendKey: randomUUID() },
        });
        await send('First.', null);
        expect(shown.messages().map(({ text }) => text)).toEqual(['Oh, {{user}}.', 'First.']);
        await shown.until(() => asked.includes('/props'));
        const { at } = shown.view(MESSAGES_VIEW);
        await send('Second.', at);
        expect(shown.messages().map(({ text }) => text)).toEqual(['Oh, {{user}}.', 'First.', 'Second.']);
        getReady(undefined);
        await shown.until(() => shown.view(MESSAGES_VIEW).notes.end.tokens.includes(3));
        await shown.until(() => shown.messages().at(-1).text === 'A reply.');
    } finally {
        getReady(undefined);
        server.closeAllConnections();
        server.close();
    }
});
