import type { AddressInfo } from 'node:net';
import express from 'express';
import * as v from 'valibot';
import { REF, rootKey } from '@st/protocol';
import type { ActionAnswer, ViewPush } from '@st/protocol';
import { afterAll, afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { Refused, createUi, defineFeature, entity, patch } from './index.ts';
import type { Connection, PageEnd, Reading, User } from './index.ts';
import { listEdits } from './held.ts';

const alice: User = { handle: 'alice', directories: { root: '/users/alice' } };
const bob: User = { handle: 'bob', directories: { root: '/users/bob' } };

type Item = { id: string; text: string };
let items: Item[] = [];
let counts = new Map<string, number>();
let release = () => {};
let held = Promise.resolve();
let storeReads = 0;
const closed: string[] = [];
const lastChats = new Map<string, { tree: string }>();
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

const itemEntity = (item: Item) => entity(`item:${item.id}`, { ...item });

// The view `slow` waits for it.
let slowness = Promise.resolve();
let slowReads = 0;
let readsStoreSlowly = false;

const feature = defineFeature({
    schemas: {
        'count.add': v.object({ by: v.number() }),
        'count.refuse': v.object({}),
        'count.fail': v.object({}),
        'count.damaged': v.object({}),
        'own.both': v.object({}),
        'items.write': v.object({ text: v.string() }),
        'items.writeThenCount': v.object({ text: v.string() }),
    },
    views: {
        count: async ({ user, chat }) => ({ count: counts.get(user.handle) ?? 0, chat: chat?.tree ?? null }),
        items: async () => {
            storeReads++;
            return { items: items.map(itemEntity), total: items.length };
        },
        slow: async () => {
            slowReads++;
            if (readsStoreSlowly) storeReads++;
            await slowness;
            return { slow: slowReads };
        },
        first: async () => {
            storeReads++;
            return { first: items[0] ? itemEntity(items[0]) : null };
        },
        parts: async function* () {
            yield { pages: { 0: ['a'] }, count: 1 };
            await held;
            yield patch({ pages: { 1: ['b'] }, count: 2 });
        },
    },
    actions: {
        'count.add': async ({ user }, { by }) => {
            counts.set(user.handle, (counts.get(user.handle) ?? 0) + by);
            return { changed: ['count'] };
        },
        'count.refuse': async () => ({ rejected: 'not now' }),
        'count.fail': async () => {
            throw new Error('failed');
        },
        'count.damaged': async () => {
            throw new Error('damaged');
        },
        'own.both': async () => ({ changed: ['count', 'parts'], own: ['count'] }),
        'items.write': async (_context, { text }) => {
            items = [{ id: 'a', text }];
            ui.storeChanged(alice, 'store');
            return { changed: [], own: ['items'] };
        },
        // Calls `storeChanged`, then waits before changing `count`, so the store change is reported mid-action.
        'items.writeThenCount': async ({ user }, { text }) => {
            items = [{ id: 'a', text }];
            ui.storeChanged(alice, 'store');
            await new Promise((resolve) => setTimeout(resolve, 10));
            counts.set(user.handle, (counts.get(user.handle) ?? 0) + 1);
            return { changed: ['count'], own: ['count'] };
        },
    },
    querySchemas: {
        'count.get': v.object({ plus: v.number() }),
        'count.wait': v.object({}),
        'count.who': v.object({}),
    },
    queries: {
        'count.get': async ({ user }, { plus }) => {
            if (plus < 0) throw new Refused('It only grows.');
            return { count: (counts.get(user.handle) ?? 0) + plus };
        },
        'count.wait': ({ signal }) =>
            new Promise((resolve) => {
                signal.addEventListener('abort', () => {
                    resolve(null);
                });
            }),
        'count.who': async ({ tab }) => tab && { session: tab.session, chat: tab.chat },
    },
    followChat: ['count'],
    sessionClosed: (session) => closed.push(session),
});

// When true, every read counts as depending on the store, not only reads that hit it.
let readingItems = false;
const ui = createUi([feature], {
    refusalOf: async (_user, error) =>
        error instanceof Error && error.message === 'damaged' ? "It is damaged and can't be read." : null,
    userOf: (request) => (request.get('X-User') === 'bob' ? bob : alice),
    chatOf: async (_user, history) => (history === '404' ? null : { tree: history }),
    lastChat: async (_user, session) => lastChats.get(session) ?? null,
    reading: (): Reading => {
        const before = storeReads;
        return {
            run: (read) => read(),
            end: () => {},
            visited: () => ({ meets: (changes) => changes === 'store' && (storeReads > before || readingItems) }),
        };
    },
});

const app = express();
app.use(express.json());
app.use('/api/ui', ui.router);
const server = app.listen(0);
afterAll(() => void server.close());
const origin = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

let next = 0;
const newSession = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;

const connections: Connection[] = [];
// The last connection made for a home session.
const connected = new Map<string, Connection>();
afterEach(() => {
    for (const connection of connections.splice(0)) connection.close();
    connected.clear();
});

function connect(user: User, home: string, push: PageEnd['push'] = () => {}): Connection {
    const connection = ui.connect(user, home, null, { push });
    connections.push(connection);
    connected.set(home, connection);
    return connection;
}

// Sends an action on the last connection, for a tab of any session.
const send = (session: string, type: string, payload: unknown): Promise<ActionAnswer> =>
    (connected.get(session) ?? connections.at(-1)!).act({ session, type, payload });

async function post(type: string, payload: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(`${origin()}/api/ui/${type}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
    });
    return { status: response.status, body: (await response.json()) as unknown };
}

// Connects a window and syncs it with nothing held.
async function windowOf(user = alice, sessions = [newSession()]) {
    const pushes: ViewPush[] = [];
    const connection = connect(user, sessions[0]!, (push) => pushes.push(push));
    const detach = sessions.map((session) => connection.attach(session));
    const synced = await send(sessions[0]!, 'window.sync', {
        held: {},
        sessions: Object.fromEntries(sessions.map((session) => [session, { views: [] }])),
    });
    return { pushes, connection, detach, sessions, synced, home: sessions[0]! };
}

const changesOf = (pushes: ViewPush[]) => pushes.flatMap((push) => push.entities);

beforeEach(() => {
    items = [];
    counts = new Map();
    storeReads = 0;
    readingItems = false;
});

test('sends nothing before the page syncs, then what its views need', async () => {
    const session = newSession();
    const pushes: ViewPush[] = [];
    const connection = connect(alice, session, (push) => pushes.push(push));
    connection.attach(session);
    expect(await send(session, 'view.open', { key: 'count' })).toEqual({ ok: true, at: null });
    await settled();
    expect(pushes).toEqual([]);
    const synced = await send(session, 'window.sync', { held: {}, sessions: { [session]: { views: ['count'] } } });
    expect(synced).toMatchObject({ ok: true, at: { seq: 1 } });
    expect(pushes).toMatchObject([
        {
            seq: 1,
            entities: [{ k: rootKey(session, 'count'), v: { value: { count: 0, chat: null } } }],
            drop: [],
        },
    ]);
    connection.close();
});

test("answers once the action's own views are pushed, and pushes the user's other windows", async () => {
    const mine = await windowOf();
    const other = await windowOf();
    const bobs = await windowOf(bob);
    for (const window of [mine, other]) await send(window.home, 'view.open', { key: 'count' });
    await send(bobs.home, 'view.open', { key: 'count' });
    for (const window of [mine, other, bobs]) window.pushes.length = 0;

    const added = await send(mine.home, 'count.add', { by: 2 });
    expect(added).toEqual({ ok: true, at: { conn: expect.any(String), seq: mine.pushes.at(-1)!.seq } });
    expect(changesOf(mine.pushes)).toMatchObject([{ b: expect.any(String), f: { value: { r: { count: { s: 2 } } } } }]);
    await settled();
    expect(changesOf(other.pushes)).toMatchObject([{ f: { value: { r: { count: { s: 2 } } } } }]);
    expect(bobs.pushes).toEqual([]);
});

test('pushes the own views before the answer and the rest after', async () => {
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'count' });
    hold();
    await send(window.home, 'view.open', { key: 'parts' });
    release();
    await settled();
    window.pushes.length = 0;
    hold();
    counts.set('alice', 5);
    const answer = await send(window.home, 'own.both', {});
    const countPush = window.pushes.find((push) => rootKey(window.home, 'count') in push.read)!;
    expect(answer.at?.seq).toBe(countPush.seq);
    await settled();
    expect(window.pushes.at(-1)!.read).toHaveProperty(rootKey(window.home, 'parts'));
    release();
});

function hold() {
    held = new Promise((resolve) => {
        release = () => resolve();
    });
}

test('sends a list as keyed edits and each entity once, however many views reach it', async () => {
    items = [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
    ];
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'items' });
    await send(window.home, 'view.open', { key: 'first' });
    const first = changesOf(window.pushes);
    expect(first.filter((change) => change.k === 'item:a')).toHaveLength(1);
    expect(first.find((change) => change.k === rootKey(window.home, 'first'))).toMatchObject({
        v: { value: { first: { [REF]: 'item:a' } } },
    });

    window.pushes.length = 0;
    items = [{ id: 'c', text: 'C' }, ...items.map((item) => (item.id === 'b' ? { ...item, text: 'B2' } : item))];
    ui.storeChanged(alice, 'store');
    await settled();
    const changes = changesOf(window.pushes);
    expect(changes.map((change) => change.k).sort()).toEqual(
        ['item:b', 'item:c', rootKey(window.home, 'items'), rootKey(window.home, 'first')].sort(),
    );
    expect(changes.find((change) => change.k === 'item:b')).toMatchObject({ f: { text: { s: 'B2' } } });
    expect(changes.find((change) => change.k === rootKey(window.home, 'items'))).toMatchObject({
        f: { value: { r: { items: { l: [['item:c']] }, total: { s: 3 } } } },
    });
});

test('drops an entity once no shown view reaches it', async () => {
    items = [{ id: 'a', text: 'A' }];
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'items' });
    await send(window.home, 'view.open', { key: 'first' });
    window.pushes.length = 0;
    await send(window.home, 'view.close', { key: 'items' });
    expect(window.pushes.flatMap((push) => push.drop)).toEqual([rootKey(window.home, 'items')]);
    items = [];
    ui.storeChanged(alice, 'store');
    readingItems = true;
    ui.changed(alice, ['first']);
    await settled();
    expect(window.pushes.flatMap((push) => push.drop)).toEqual([rootKey(window.home, 'items'), 'item:a']);
    window.detach[0]!();
    await settled();
    expect(window.pushes.at(-1)!.drop).toEqual([rootKey(window.home, 'first')]);
});

test('reads again only the views whose last read read what changed', async () => {
    items = [{ id: 'a', text: 'A' }];
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'items' });
    await send(window.home, 'view.open', { key: 'count' });
    window.pushes.length = 0;
    const reads = storeReads;
    ui.storeChanged(alice, 'store');
    await settled();
    expect(storeReads).toBe(reads + 1);
    ui.storeChanged(alice, 'files');
    await settled();
    expect(storeReads).toBe(reads + 1);
    expect(window.pushes).toEqual([]);
});

test('merges a patch part into what the window holds', async () => {
    const window = await windowOf();
    hold();
    await send(window.home, 'view.open', { key: 'parts' });
    expect(changesOf(window.pushes)).toMatchObject([{ v: { value: { pages: { 0: ['a'] }, count: 1 } } }]);
    release();
    await settled();
    expect(changesOf(window.pushes)[1]).toMatchObject({
        f: { value: { r: { pages: { r: { 1: { s: ['b'] } } }, count: { s: 2 } } } },
    });
    expect((changesOf(window.pushes)[1] as { f: Record<string, unknown> }).f['value']).not.toHaveProperty(
        'r.pages.r.0',
    );
});

test('a reconnected page holding what is current is sent nothing again, and an entity no view reaches is dropped', async () => {
    items = [{ id: 'a', text: 'A' }];
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'items' });
    const hashes = Object.fromEntries(changesOf(window.pushes).map((change) => [change.k, change.h!]));
    window.connection.close();

    const pushes: ViewPush[] = [];
    const connection = connect(alice, window.home, (push) => pushes.push(push));
    connection.attach(window.home);
    await send(window.home, 'window.sync', {
        held: { ...hashes, 'item:gone': 'x' },
        sessions: { [window.home]: { views: ['items'] } },
    });
    expect(changesOf(pushes)).toEqual([]);
    expect(pushes.flatMap((push) => push.drop)).toEqual(['item:gone']);
    expect(pushes[0]!.read).toHaveProperty(rootKey(window.home, 'items'));
    items = [{ id: 'a', text: 'A2' }];
    ui.storeChanged(alice, 'store');
    await settled();
    expect(changesOf(pushes)).toEqual([
        { k: 'item:a', h: expect.any(String), b: hashes['item:a'], f: { text: { s: 'A2' } } },
    ]);
    connection.close();
});

test("marks the chat's views when the chat changes", async () => {
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'count' });
    window.pushes.length = 0;
    expect((await send(window.home, 'chat.open', { history: '5' })).ok).toBe(true);
    expect(changesOf(window.pushes)).toMatchObject([{ f: { value: { r: { chat: { s: '5' } } } } }]);
    window.pushes.length = 0;
    ui.showChat(alice, window.home, null, { tree: '7' });
    await settled();
    expect(changesOf(window.pushes)).toMatchObject([{ f: { value: { r: { chat: { s: '7' } } } } }]);
    await send(window.home, 'chat.open', { history: '404' });
    expect(changesOf(window.pushes).at(-1)).toMatchObject({ f: { value: { r: { chat: { s: null } } } } });
    expect((await send(window.home, 'chat.open', { history: 'x.png' })).ok).toBe(false);
});

test('a tab opened again is in the chat its session was in', async () => {
    const window = await windowOf();
    const session = newSession();
    lastChats.set(session, { tree: '9' });
    window.connection.attach(session);
    await send(session, 'view.open', { key: 'count' });
    expect(changesOf(window.pushes).at(-1)).toMatchObject({ v: { value: { chat: '9' } } });
});

test('an open tab follows its session to another chat', async () => {
    const window = await windowOf();
    const session = newSession();
    window.connection.attach(session);
    await send(session, 'view.open', { key: 'count' });
    lastChats.set(session, { tree: '9' });
    await ui.sessionMoved(alice, session);
    await expect
        .poll(() => changesOf(window.pushes).at(-1))
        .toMatchObject({ f: { value: { r: { chat: { s: '9' } } } } });
});

test('a tab acting for another reads its chat, and follows it', async () => {
    const window = await windowOf();
    const page = newSession();
    window.connection.attach(page, window.home);
    await send(window.home, 'chat.open', { history: '5' });
    await send(page, 'view.open', { key: 'count' });
    expect(changesOf(window.pushes).at(-1)).toMatchObject({ v: { value: { chat: '5' } } });
    window.pushes.length = 0;
    ui.showChat(alice, window.home, null, { tree: '7' });
    await settled();
    expect(changesOf(window.pushes)).toMatchObject([
        { k: rootKey(page, 'count'), f: { value: { r: { chat: { s: '7' } } } } },
    ]);
});

test('refuses what it cannot run, and marks the feature changed after a failure', async () => {
    const window = await windowOf();
    expect(await send(window.home, 'count.refuse', {})).toMatchObject({ ok: false, error: 'not now' });
    expect(await send(window.home, 'count.add', { by: 'x' })).toMatchObject({ ok: false });
    expect(await send(window.home, 'nothing', {})).toMatchObject({ ok: false, error: 'no action nothing' });
    expect(await send('not a session', 'count.add', { by: 1 })).toMatchObject({ error: 'no session' });
    await send(window.home, 'view.open', { key: 'count' });
    window.pushes.length = 0;
    counts.set('alice', 9);
    expect(await send(window.home, 'count.fail', {})).toMatchObject({ ok: false, error: 'internal' });
    expect(await send(window.home, 'count.damaged', {})).toMatchObject({
        ok: false,
        error: "It is damaged and can't be read.",
    });
    await settled();
    expect(changesOf(window.pushes)).toMatchObject([{ f: { value: { r: { count: { s: 9 } } } } }]);
});

test("closes a session when its last window lets it go, or another user's takes it", async () => {
    const session = newSession();
    const one = connect(alice, session);
    const two = connect(alice, session);
    const stopOne = one.attach(session);
    two.attach(session);
    stopOne();
    expect(closed).not.toContain(session);
    two.close();
    expect(closed).toContain(session);
    const three = connect(alice, session);
    three.attach(session);
    connect(bob, session).attach(session);
    expect(closed.filter((each) => each === session)).toHaveLength(2);
});

test('answers a read without a tab, view or push', async () => {
    counts.set('bob', 5);
    const answer = await post('count.get', { plus: 1 }, { 'X-User': 'bob' });
    expect(answer).toEqual({ status: 200, body: { ok: true, value: { count: 6 } } });
});

test('answers a tab over its connection, without holding up what is pushed meanwhile', async () => {
    const window = await windowOf();
    counts.set('alice', 2);
    expect(await send(window.home, 'count.get', { plus: 1 })).toEqual({ ok: true, outcome: { count: 3 }, at: null });
    expect(await send(window.home, 'count.get', { plus: -1 })).toEqual({
        ok: false,
        error: 'It only grows.',
        at: null,
    });
    expect(await send(window.home, 'count.get', {})).toMatchObject({ ok: false });
    expect(await send(window.home, 'count.who', {})).toMatchObject({ outcome: { session: window.home, chat: null } });

    await send(window.home, 'view.open', { key: 'count' });
    window.pushes.length = 0;
    const waiting = send(window.home, 'count.wait', {});
    await settled();
    ui.changed(alice, ['count']);
    counts.set('alice', 7);
    await settled();
    expect(changesOf(window.pushes)).toMatchObject([{ f: { value: { r: { count: { s: 7 } } } } }]);
    window.connection.close();
    expect(await waiting).toEqual({ ok: true, outcome: null, at: null });
});

test('each action has its own address, with the same checks and the same effect on open pages', async () => {
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'count' });
    window.pushes.length = 0;
    const session = { 'X-ST-Session': newSession() };
    expect(await post('count.add', { by: 3 }, session)).toEqual({ status: 200, body: { ok: true } });
    await settled();
    expect(changesOf(window.pushes)).toMatchObject([{ f: { value: { r: { count: { s: 3 } } } } }]);
    expect((await post('count.add', { by: 'x' }, session)).status).toBe(400);
    expect(await post('count.add', { by: 1 })).toEqual({ status: 400, body: { ok: false, error: 'no session' } });
    expect((await post('count.fail', {}, session)).status).toBe(500);
    expect((await post('count.damaged', {}, session)).status).toBe(409);
});

test('an action sent again with its id is done once and gets its first answer, on any window or address', async () => {
    const id = newSession();
    const action = { id, session: newSession(), type: 'count.add', payload: { by: 2 } };
    const first = await windowOf();
    const [one, two] = await Promise.all([first.connection.act(action), first.connection.act(action)]);
    expect([one.ok, two.ok, counts.get('alice')]).toEqual([true, true, 2]);
    first.connection.close();
    const second = await windowOf();
    expect((await second.connection.act({ ...action, again: true })).ok).toBe(true);
    const headers = { 'X-ST-Session': action.session, 'X-ST-Action-Id': id };
    expect((await post('count.add', { by: 2 }, headers)).body).toEqual({ ok: true });
    expect(counts.get('alice')).toBe(2);
});

test("a view isn't read while the page can't take more, and then once, as it is then", async () => {
    let room = () => {};
    const pushes: ViewPush[] = [];
    const waiting = { full: false };
    const session = newSession();
    const connection = ui.connect(alice, session, null, {
        push: (push) => pushes.push(push),
        room: async () => {
            if (waiting.full) await new Promise<void>((resolve) => (room = resolve));
        },
    });
    connections.push(connection);
    connection.attach(session);
    const sessions = { [session]: { views: ['items'] } };
    await connection.act({ session, type: 'window.sync', payload: { held: {}, sessions } });
    pushes.length = 0;
    waiting.full = true;
    const reads = storeReads;
    for (let i = 0; i < 50; i++) {
        items = [{ id: 'a', text: String(i) }];
        ui.storeChanged(alice, 'store');
        await new Promise((resolve) => setImmediate(resolve));
    }
    expect([storeReads, pushes.length]).toEqual([reads, 0]);
    waiting.full = false;
    room();
    await settled();
    expect(storeReads - reads).toBeLessThanOrEqual(2);
    expect(changesOf(pushes).find((change) => change.k === 'item:a')).toMatchObject({ v: { text: '49' } });
});

test.each([
    [
        ['a', 'b', 'c'],
        ['a', 'b', 'c', 'd'],
        [3, ['d']],
    ],
    [['a', 'b', 'c'], ['d', 'a', 'b', 'c'], [['d']]],
    [
        ['a', 'b', 'c'],
        ['c', 'a', 'b'],
        [['c'], 2, -1],
    ],
    [
        ['a', 'b', 'c'],
        ['a', 'c'],
        [1, -1],
    ],
    [['a', 'b'], [], [-2]],
    [[], ['a'], [['a']]],
])('edits %j into %j', (from, to, edits) => {
    expect(listEdits(from, to)).toEqual(edits);
});

test('answers once an own view the action marked only through the store is pushed', async () => {
    items = [{ id: 'a', text: 'A' }];
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'items' });
    window.pushes.length = 0;
    const answer = await send(window.home, 'items.write', { text: 'A2' });
    const itemsPush = window.pushes.find((push) => rootKey(window.home, 'items') in push.read)!;
    expect(answer.at?.seq).toBe(itemsPush.seq);
    expect(changesOf(window.pushes)).toMatchObject([{ k: 'item:a', f: { text: { s: 'A2' } } }]);
});

test("an action's own views are pushed first, though it wrote the store before it finished", async () => {
    const window = await windowOf();
    await send(window.home, 'view.open', { key: 'items' });
    await send(window.home, 'view.open', { key: 'count' });
    window.pushes.length = 0;
    const answer = await send(window.home, 'items.writeThenCount', { text: 'late' });
    const countPush = window.pushes.find((push) => rootKey(window.home, 'count') in push.read)!;
    expect(answer.at?.seq).toBe(countPush.seq);
    expect(window.pushes[0]).toBe(countPush);
    await settled();
    expect(window.pushes.some((push) => rootKey(window.home, 'items') in push.read)).toBe(true);
});

test('a slow view holds up neither other views nor the answers to actions', async () => {
    let finish = () => {};
    slowness = new Promise((resolve) => {
        finish = resolve;
    });
    const window = await windowOf();
    const opening = send(window.home, 'view.open', { key: 'slow' });
    await send(window.home, 'view.open', { key: 'count' });
    expect(await send(window.home, 'count.add', { by: 1 })).toMatchObject({ ok: true });
    expect(changesOf(window.pushes).map(({ k }) => k)).not.toContain(rootKey(window.home, 'slow'));
    finish();
    await opening;
    expect(changesOf(window.pushes).map(({ k }) => k)).toContain(rootKey(window.home, 'slow'));
});

test('a view is read again after a change during its read only if it had read what changed', async () => {
    for (const reads of [false, true]) {
        readsStoreSlowly = reads;
        let finish = () => {};
        slowness = new Promise((resolve) => {
            finish = resolve;
        });
        const window = await windowOf();
        const opening = send(window.home, 'view.open', { key: 'slow' });
        await settled();
        const before = slowReads;
        ui.storeChanged(alice, 'store');
        ui.storeChanged(alice, 'store');
        finish();
        await opening;
        await settled();
        expect(slowReads).toBe(before + (reads ? 1 : 0));
        window.connection.close();
    }
});

test('views of a group are pushed at once, however much slower one of them is read', async () => {
    let stored = 0;
    let isWritten = false;
    let reading = Promise.resolve();
    const shared = () => entity('shared', { stored });
    const grouped = createUi(
        [
            defineFeature({
                schemas: {},
                views: {
                    messages: async () => {
                        const now = { stored, shared: shared() };
                        await reading;
                        return now;
                    },
                    writing: async () => ({ isWritten, ...(isWritten ? {} : { shared: shared() }) }),
                    apart: async () => ({ stored }),
                },
                actions: {},
            }),
        ],
        { userOf: () => alice, chatOf: async () => null, together: [['messages', 'writing']] },
    );
    const session = newSession();
    const pushes: ViewPush[] = [];
    const window = grouped.connect(alice, session, null, { push: (push) => pushes.push(push) });
    connections.push(window);
    window.attach(session);
    const views = ['messages', 'writing', 'apart'];
    await window.act({ session, type: 'window.sync', payload: { held: {}, sessions: { [session]: { views } } } });
    const roots = ['messages', 'writing'].map((key) => rootKey(session, key));
    const readsOf = () => pushes.splice(0).map((push) => Object.keys(push.read));
    readsOf();

    let finish = () => {};
    reading = new Promise((resolve) => {
        finish = resolve;
    });
    stored = 1;
    grouped.changed(alice, ['messages', 'apart']);
    await settled();
    isWritten = true;
    grouped.changed(alice, ['writing']);
    await settled();
    expect(readsOf()).toEqual([[rootKey(session, 'apart')]]);
    finish();
    await settled();
    expect(readsOf()).toEqual([[roots[0]], [roots[1]]]);

    stored = 2;
    isWritten = false;
    grouped.changed(alice, ['messages', 'writing']);
    await settled();
    const [push, ...others] = pushes;
    expect(others).toEqual([]);
    expect(Object.keys(push!.read)).toEqual(roots);
    expect(push!.drop).toEqual([]);
});
