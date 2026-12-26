import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { Link } from '@st/protocol/link';
import { CLOSE, CLOSE_RETURNING, helloFrame, readFrame } from '@st/protocol/wire';
import type { ActionMessage, Hello, Welcome } from '@st/protocol/wire';
import type { ActionAnswer, ViewPush } from '@st/protocol';
import { createConnections } from './connection.ts';
import type { Connections, Page, Socket, Visitor } from './connection.ts';
import type { Sent, User } from './index.ts';

const SESSION = '00000000-0000-4000-8000-000000000001';
const alice: User = { handle: 'alice', directories: { root: '/users/alice' } };
const uploads = fs.mkdtempSync(path.join(os.tmpdir(), 'connection-test-'));

type Opened = { page: Page; closed: boolean; confirmed: string[] };
let opened: Opened[] = [];
let loggedIn = true;
let act: (sent: Sent) => Promise<ActionAnswer> = async () => ({ ok: true, at: null });
let connections: Connections;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    opened = [];
    loggedIn = true;
    connections = createConnections({
        uploads,
        open: async (_visitor, _hello, page) => {
            const each: Opened = { page, closed: false, confirmed: [] };
            opened.push(each);
            const connection = {
                attach: () => () => {},
                act: (sent: Sent) => act(sent),
                confirmed: (id: string) => void each.confirmed.push(id),
                isQuery: (type: string) => type === 'ask',
                close: () => {},
            };
            return { connection, close: () => void (each.closed = true) };
        },
    });
});
afterEach(() => vi.useRealTimers());

const visitor: Visitor = { user: alice, csrf: (token) => token === 'csrf', allowed: async () => loggedIn };
const passes = (ms = 0) =>
    vi.isFakeTimers() ? vi.advanceTimersByTimeAsync(ms) : new Promise((r) => setTimeout(r, ms));

// A page's end of the connection. `silent`: its frames don't arrive and the socket isn't closed.
function pageOf(tab = 'browser-tab-1') {
    const got: unknown[] = [];
    let link = new Link({ receive: (message) => got.push(message) });
    let window: string | null = null;
    async function connect(fields: Partial<Hello> = {}) {
        const state = { silent: false, code: null as number | null, welcome: null as Welcome | null, frames: 0 };
        const begin = (welcome: Welcome) => {
            state.welcome = welcome;
            if (welcome.held) return;
            if (!welcome.resumed) link = new Link({ receive: (message) => got.push(message) });
            window = welcome.window;
            const send = (frame: string | Uint8Array) => {
                if (!state.silent) server.receive(frame);
            };
            link.attach({ send }, welcome.got);
        };
        const socket: Socket = {
            send(frame) {
                state.frames++;
                if (state.silent) return;
                if (state.welcome) link.take(frame);
                else begin((readFrame(frame) as { value: Welcome }).value);
            },
            close(code) {
                state.code = code;
                link.detach();
                server.closed(code);
            },
        };
        const server = connections.accept(visitor, socket);
        const resume = window === null ? null : { window, got: link.got };
        server.receive(helloFrame({ csrf: 'csrf', session: SESSION, tab, device: null, resume, ...fields }));
        await passes();
        return {
            state,
            server,
            lose() {
                link.detach();
                server.closed(1006);
            },
        };
    }
    const send = (message: Partial<ActionMessage> & { id: string }) =>
        link.send({ session: SESSION, type: 'x', payload: null, ...message }, { lane: SESSION });
    return { connect, send, got, link: () => link };
}

const views = (seq: number): ViewPush => ({ type: 'views', conn: 'c', seq, entities: [], drop: [], read: {} });

test('a page that comes back gets what it missed, once, in the window it had', async () => {
    const page = pageOf();
    const first = await page.connect();
    opened[0]!.page.push(views(1));
    await passes();
    first.lose();
    opened[0]!.page.push(views(2));
    opened[0]!.page.push(views(3));
    await passes(60_000);
    const { state } = await page.connect();
    expect(state.welcome).toMatchObject({ held: false, resumed: true });
    expect(page.got).toEqual([views(1), views(2), views(3)]);
    expect(opened).toHaveLength(1);
});

test('forgets the window of a page that stays away or was closed', async () => {
    const away = pageOf();
    (await away.connect()).lose();
    await passes(130_000);
    expect(opened[0]!.closed).toBe(true);
    expect((await away.connect()).state.welcome).toMatchObject({ resumed: false });

    const left = pageOf('browser-tab-2');
    (await left.connect()).server.closed(1001);
    expect(opened[2]!.closed).toBe(true);
    const returning = pageOf('browser-tab-3');
    (await returning.connect()).server.closed(CLOSE_RETURNING);
    expect(opened[3]!.closed).toBe(false);
});

test('an answer lost with the connection arrives after it, and the action runs once', async () => {
    const page = pageOf();
    const ran: string[] = [];
    let finish = () => {};
    act = async ({ id }) => {
        ran.push(id!);
        await new Promise<void>((resolve) => (finish = resolve));
        return { ok: true, at: null };
    };
    const first = await page.connect();
    page.send({ id: 'one' });
    await passes();
    first.lose();
    finish();
    await passes(5000);
    await page.connect();
    expect(ran).toEqual(['one']);
    expect(page.got).toEqual([{ type: 'answer', id: 'one', answer: { ok: true, at: null } }]);
    expect(opened[0]!.confirmed).toEqual([]);
    await passes(2000);
    expect(opened[0]!.confirmed).toEqual(['one']);
});

test('actions start in the order sent, and a slow one holds up no answer of others', async () => {
    const page = pageOf();
    const started: string[] = [];
    act = async ({ id }) => {
        started.push(id!);
        if (id === 'slow') await new Promise((resolve) => setTimeout(resolve, 1000));
        return { ok: true, at: null };
    };
    await page.connect();
    for (const id of ['slow', 'a', 'b']) page.send({ id });
    await passes(10);
    expect(started).toEqual(['slow', 'a', 'b']);
    expect(page.got).toMatchObject([{ id: 'a' }, { id: 'b' }]);
    await passes(1000);
    expect(page.got).toMatchObject([{ id: 'a' }, { id: 'b' }, { id: 'slow' }]);
});

test('closes a connection that went silent, and says something before the page thinks so', async () => {
    const page = pageOf();
    const { state } = await page.connect();
    const { frames } = state;
    await passes(24_000);
    expect(state.frames).toBeGreaterThan(frames);
    expect(state.code).toBeNull();
    state.silent = true;
    await passes(60_000);
    expect(state.code).toBe(CLOSE.silent);
    expect(opened[0]!.closed).toBe(false);
});

test('refuses a wrong CSRF token, and ends with the login', async () => {
    const stranger = await pageOf().connect({ csrf: 'other' });
    expect(stranger.state).toMatchObject({ code: CLOSE.login, welcome: null });
    expect(opened).toHaveLength(0);

    const page = pageOf();
    const ran: Sent[] = [];
    act = async (sent) => {
        ran.push(sent);
        return { ok: true, at: null };
    };
    const { state } = await page.connect();
    loggedIn = false;
    page.send({ id: 'one' });
    await passes();
    expect([ran, state.code, opened[0]!.closed]).toEqual([[], CLOSE.login, true]);

    loggedIn = true;
    const again = await page.connect();
    connections.closeLogin('csrf');
    expect(again.state.code).toBe(CLOSE.login);
});

test('closes on a message it cannot read, and on a page that never says hello', async () => {
    const page = pageOf();
    const { state, server } = await page.connect();
    server.receive('m5 {"id":1}');
    expect([state.code, opened[0]!.closed]).toEqual([CLOSE.invalid, true]);
    let code = 0;
    connections.accept(visitor, { send: () => {}, close: (each) => void (code = each) });
    await passes(11_000);
    expect(code).toBe(CLOSE.invalid);
});

// Actions are answered with `outcome` once the function they add to the returned list is called.
function held(outcome: (sent: Sent) => string) {
    const answers: (() => void)[] = [];
    act = (sent) =>
        new Promise((resolve) => {
            answers.push(() => {
                resolve({ ok: true, outcome: outcome(sent), at: null });
            });
        });
    return answers;
}

test('starts a window over when too much waits for its page', async () => {
    const page = pageOf();
    const { state } = await page.connect();
    const answers = held(() => 'x'.repeat(100_000));
    for (let i = 0; i < 100; i++) page.send({ id: String(i) });
    await passes();
    state.silent = true;
    let sent = 0;
    while (!opened[0]!.closed && sent < 100) {
        answers[sent]!();
        await passes();
        sent++;
    }
    expect(sent).toBeLessThan(15);
    expect(state.code).toBe(CLOSE.slow);
});

test('a file reaches its action whole and is removed afterwards', async () => {
    vi.useRealTimers();
    const page = pageOf();
    let there = '';
    act = async ({ upload }) => {
        there = upload!.path;
        return { ok: true, outcome: fs.statSync(there).size, at: null };
    };
    await page.connect();
    const read = async (start: number, end: number) => new Uint8Array(end - start);
    const number = page.link().sendFile({ size: 100_000, read }, { lane: 'files' });
    page.send({ id: 'one', file: { number, name: 'a.png', type: 'image/png', size: 100_000 } });
    await vi.waitFor(() => {
        expect(page.got).toMatchObject([{ id: 'one', answer: { ok: true, outcome: 100_000 } }]);
    });
    await vi.waitFor(() => {
        expect(fs.existsSync(there)).toBe(false);
    });
});

test('a big answer to a query is only waited for', async () => {
    const page = pageOf();
    const { state } = await page.connect();
    const answers = held(({ type }) => (type === 'ask' ? 'x'.repeat(3_000_000) : 'x'));
    page.send({ id: 'prompt', type: 'ask' });
    page.send({ id: 'small' });
    await passes();
    state.silent = true;
    for (const answer of answers) {
        answer();
        await passes(10);
    }
    expect(opened[0]!.closed).toBe(false);
});
