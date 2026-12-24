import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { Link } from '@st/protocol/link';
import { CLOSE, CLOSE_RETURNING, helloFrame, readFrame } from '@st/protocol/wire';
import type { ActionMessage, Hello } from '@st/protocol/wire';
import { openConnection } from '../src/connection.ts';
import type { ConnectionOptions, PageConnection, Pushed } from '../src/connection.ts';

// The server the page's sockets reach. `refuses`: an upgrade gets this status. `keeps`: it still has the page's window.
const server = {
    refuses: null as number | null,
    origin: true,
    keeps: true,
    silent: false,
    closesLogin: false,
    hellos: [] as Hello[],
    got: [] as ActionMessage[],
    link: null as Link | null,
};
const sockets: FakeSocket[] = [];

class FakeSocket {
    binaryType = '';
    onopen: (() => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    closedWith: number | null = null;
    readonly url: string;

    constructor(url: string | URL) {
        this.url = String(url);
        sockets.push(this);
        queueMicrotask(() => {
            if (server.refuses === null) this.onopen?.();
            else this.onclose?.({ code: 1006 });
        });
    }

    #deliver(frame: string | Uint8Array) {
        const data = typeof frame === 'string' ? frame : frame.slice().buffer;
        queueMicrotask(() => {
            if (!server.silent && this.closedWith === null) this.onmessage?.({ data });
        });
    }

    send(frame: string | Uint8Array) {
        if (server.silent) return;
        const read = readFrame(frame);
        if (read.kind !== 'hello') {
            server.link?.take(frame);
            return;
        }
        const hello = read.value as Hello;
        server.hellos.push(hello);
        if (server.closesLogin) {
            queueMicrotask(() => this.onclose?.({ code: CLOSE.login }));
            return;
        }
        const resumed = server.keeps && server.link !== null && hello.resume !== null;
        if (!resumed) server.link = new Link({ receive: (message) => server.got.push(message as ActionMessage) });
        const link = server.link!;
        this.#deliver(helloFrame({ held: false, window: 'w', resumed, got: link.got }));
        link.attach({ send: (each) => this.#deliver(each) }, resumed ? hello.resume!.got : { to: 0, more: [] });
    }

    close(code: number) {
        this.closedWith = code;
    }

    // The network drops it.
    drop() {
        server.link?.detach();
        this.closedWith = 1006;
        this.onclose?.({ code: 1006 });
    }
}

const events: string[] = [];
const pages: PageConnection[] = [];
const pushed: Pushed[] = [];
const passes = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const answer = (id: string) => server.link!.send({ type: 'answer', id, answer: { ok: true, at: null } }, { lane: 'a' });

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ origin: server.origin }), { status: server.refuses ?? 426 })),
    );
    Object.assign(server, { refuses: null, origin: true, keeps: true, silent: false, closesLogin: false, link: null });
    server.hellos.length = server.got.length = events.length = pushed.length = 0;
    sockets.length = 0;
});
afterEach(() => {
    for (const page of pages.splice(0)) page.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

async function open(options: Partial<ConnectionOptions> = {}) {
    const page = openConnection({
        path: '/api/ui/connection',
        ticket: async () => null,
        hello: async (renew) => ({ csrf: renew ? 'renewed' : 'csrf', session: 's', tab: 't', device: null }),
        opened: (resumed) => events.push(resumed ? 'resumed' : 'opened'),
        lost: () => events.push('lost'),
        refused: (reason) => events.push(`refused: ${reason}`),
        held: () => events.push('held'),
        receive: (message) => pushed.push(message),
        ...options,
    });
    pages.push(page);
    await passes();
    return page;
}

test('an action sent while there is no connection waits for one', async () => {
    server.refuses = 503;
    const page = await open();
    const done = page.act('s', 'note.set', { note: 'n' });
    await passes(10_000);
    server.refuses = null;
    await passes(30_000);
    expect(server.got).toMatchObject([{ session: 's', type: 'note.set', payload: { note: 'n' } }]);
    answer(server.got[0]!.id);
    await passes();
    expect(await done).toEqual({ ok: true, at: null });
});

test('an action whose answer was lost with the connection still gets it, and is sent once', async () => {
    const page = await open();
    const done = page.act('s', 'note.set', {});
    await passes();
    sockets[0]!.drop();
    answer(server.got[0]!.id);
    await passes(5000);
    expect(events).toEqual(['opened', 'lost', 'resumed']);
    expect(server.got).toHaveLength(1);
    expect(await done).toEqual({ ok: true, at: null });
});

test('to a server that lost the window, unanswered actions go again with the ids they had', async () => {
    const page = await open();
    void page.act('s', 'note.set', { note: 'n' });
    const shown = page.act('s', 'view.open', { key: 'v' });
    await passes();
    const [first] = server.got;
    server.got.length = 0;
    server.keeps = false;
    sockets[0]!.drop();
    await passes(5000);
    expect(events).toEqual(['opened', 'lost', 'opened']);
    expect(server.got).toEqual([{ ...first, again: true }]);
    expect(await shown).toEqual({ ok: true, at: null });
});

test('replaces a connection that says nothing though it is still open', async () => {
    await open();
    server.silent = true;
    await passes(31_000);
    expect(sockets[0]!.closedWith).toBe(CLOSE_RETURNING);
    server.silent = false;
    await passes(15_000);
    expect(events.at(-1)).toBe('resumed');
});

test('checks the connection at once when the page is back or the network changes', async () => {
    await open();
    await passes(1000);
    dispatchEvent(new Event('online'));
    await passes(4000);
    expect(sockets).toHaveLength(1);
    server.silent = true;
    dispatchEvent(new Event('online'));
    await passes(3500);
    expect(sockets).toHaveLength(2);
    expect(sockets[0]!.closedWith).toBe(CLOSE_RETURNING);
});

test('says why it is refused while normal requests work', async () => {
    server.refuses = 426;
    await open();
    await passes(500);
    expect(events).not.toContain('refused: upgrade');
    await passes(2000);
    expect(events).toContain('refused: upgrade');
    server.origin = false;
    await passes(5000);
    expect(events.at(-1)).toBe('refused: host');
    server.refuses = 401;
    await passes(10_000);
    expect(events.at(-1)).toBe('refused: login');
    vi.mocked(fetch).mockImplementation(async () => {
        throw new Error('down');
    });
    await passes(30_000);
    expect(events.at(-1)).toBe('lost');
});

test('gets a new CSRF token when the server does not take the last one, and says when that did not help', async () => {
    server.closesLogin = true;
    await open();
    await passes(1500);
    expect(server.hellos.map((hello) => hello.csrf)).toEqual(['csrf', 'renewed']);
    expect(events).toEqual(['lost', 'lost', 'refused: login']);
    server.closesLogin = false;
    await passes(5000);
    expect(events.at(-1)).toBe('opened');
});

test('adds the ticket to the address, a new one each time', async () => {
    let tickets = 0;
    await open({ ticket: async () => `t${++tickets}` });
    sockets[0]!.drop();
    await passes(5000);
    expect(sockets.map((socket) => new URL(socket.url).searchParams.get('ticket'))).toEqual(['t1', 't2']);
});

test('hands on what is not an answer', async () => {
    await open();
    server.link!.send({ type: 'tags-changed' }, { lane: 'notices' });
    await passes();
    expect(pushed).toEqual([{ type: 'tags-changed' }]);
});
