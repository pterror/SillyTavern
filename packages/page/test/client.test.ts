import { createMemo, createRoot } from 'solid-js';
import { afterEach, expect, test } from 'vite-plus/test';
import { createClient, createWindow } from '../src/client.ts';

type Sent = { type: string; payload: unknown };
const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

function server(respond: (sent: Sent) => unknown) {
    const sent: Sent[] = [];
    globalThis.fetch = (async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as Sent;
        sent.push(body);
        return new Response(JSON.stringify(respond(body)));
    }) as typeof fetch;
    return sent;
}

const frame = (version: number, value: unknown) => ({ key: 'k', version, value });

test('replaces the store value for a view with a new identity', () => {
    server(() => ({ ok: true, views: [] }));
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<{ id: string; name: string }>('k'));
    client.receive([frame(1, { id: 'a', name: 'First' })]);
    client.receive([frame(2, { id: 'b', name: 'Second' })]);
    expect(view()).toEqual({ id: 'b', name: 'Second' });
});

test('applies patches in a batch and rejects older frames', () => {
    server(() => ({ ok: true, views: [] }));
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<{ count: number; kept: boolean }>('k'));
    client.receive([
        frame(5, { count: 1, kept: true }),
        { key: 'k', version: 6, patch: { count: 2 } },
        frame(3, { count: 0, kept: false }),
    ]);
    expect(view()).toEqual({ count: 2, kept: true });
    expect(client.version('k')).toBe(6);
});

test('keeps the newest view version regardless of arrival order', async () => {
    server(() => ({ ok: true, views: [frame(5, 'five')] }));
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<string>('k'));
    await client.send('x', {});
    expect(view()).toBe('five');
    client.receive([frame(3, 'three')]);
    expect(view()).toBe('five');
    client.receive([frame(7, 'seven')]);
    expect(view()).toBe('seven');
});

test('resends its chat and views after a reconnect', async () => {
    const sent = server((body) =>
        body.type === 'view.open' ? { ok: true, views: [frame(1, 'fresh')] } : { ok: true, views: [] },
    );
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<string>('k'));
    client.receive([frame(1_000_000, 'before the restart')]);
    sent.length = 0;
    await client.reconnected({ avatar: 'cara.png' });
    expect(sent.map((s) => s.type)).toEqual(['chat.open', 'view.open']);
    expect(sent[0]?.payload).toEqual({ avatar: 'cara.png' });
    expect(view()).toBe('fresh');
});

test('treats an unreachable server or empty response as a rejection', async () => {
    globalThis.fetch = (async () => {
        throw new TypeError('network');
    }) as typeof fetch;
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    expect(await client.send('x', {})).toEqual({ ok: false, error: "The server can't be reached." });
    server(() => ({ nonsense: true }));
    expect(await client.send('x', {})).toMatchObject({ ok: false });
});

test('keeps the views of a rejection', async () => {
    server(() => ({ ok: false, error: 'no', views: [frame(9, 'as it is')] }));
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<string>('k'));
    expect(await client.send('x', {})).toEqual({ ok: false, error: 'no' });
    expect(view()).toBe('as it is');
});

test("applies a streamed response's later parts as they arrive (NDJSON)", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    globalThis.fetch = (async () => {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                const line = (value: unknown) => {
                    controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
                };
                line({ ok: true, views: [frame(10, { counts: { a: 1 }, done: false })] });
                await held;
                line({ views: [{ key: 'k', version: 11, patch: { counts: { b: 2 } } }] });
                line({ views: [{ key: 'k', version: 9, patch: { counts: { c: 3 } } }] });
                line({ views: [{ key: 'k', version: 12, patch: { done: true } }] });
                controller.close();
            },
        });
        return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
    }) as typeof fetch;
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<{ counts: Record<string, number>; done: boolean }>('k'));
    expect(await client.send('x', {})).toEqual({ ok: true });
    expect(view()).toEqual({ counts: { a: 1 }, done: false });
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view()).toEqual({ counts: { a: 1, b: 2 }, done: true });
    expect(client.version('k')).toBe(12);
});

test('applies a same-chunk part after the response', async () => {
    globalThis.fetch = (async () => {
        const lines = [
            { ok: true, views: [frame(20, { counts: { a: 1 } })] },
            { views: [{ key: 'k', version: 21, patch: { counts: { b: 2 } } }] },
            { views: [{ key: 'other', version: 22, value: 'later' }] },
        ];
        const body = lines.map((line) => `${JSON.stringify(line)}\n`).join('');
        return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
    }) as typeof fetch;
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const view = createRoot(() => client.view<{ counts: Record<string, number> }>('k'));
    const other = createRoot(() => client.view<string>('other'));
    expect(await client.send('x', {})).toEqual({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view()).toEqual({ counts: { a: 1, b: 2 } });
    expect(other()).toBe('later');
});

test("exposes a view's version reactively", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    globalThis.fetch = (async () => {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                controller.enqueue(encoder.encode(`${JSON.stringify({ ok: true, views: [] })}\n`));
                await held;
                controller.enqueue(encoder.encode(`${JSON.stringify({ views: [frame(30, 'later')] })}\n`));
                controller.close();
            },
        });
        return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
    }) as typeof fetch;
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    const viewText = createRoot(() =>
        createMemo(() => (client.version('k') > 0 ? client.view<string>('k')() : 'none')),
    );
    expect(await client.send('x', {})).toEqual({ ok: true });
    expect(viewText()).toBe('none');
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(viewText()).toBe('later');
});

type Asked = { session: string | null; type: string; payload: unknown; answer: (body: unknown) => void };

// Each request waits for its answer.
function heldServer() {
    const asked: Asked[] = [];
    globalThis.fetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
        const { type, payload } = JSON.parse(init.body) as Sent;
        const body = await new Promise<unknown>((answer) => {
            asked.push({ session: init.headers['X-ST-Session'] ?? null, type, payload, answer });
        });
        return new Response(JSON.stringify(body));
    }) as typeof fetch;
    return asked;
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

test("routes each push to its session's client and versions each session's views apart", () => {
    server(() => ({ ok: true, views: [] }));
    const window = createWindow({ headers: () => ({}), home: () => 'home' });
    const other = window.client('other');
    expect(window.client('home')).toBe(window.home);
    expect(window.client('other')).toBe(other);
    const homeView = createRoot(() => window.home.view<string>('k'));
    const otherView = createRoot(() => other.view<string>('k'));
    window.receive({ type: 'views', session: 'home', views: [frame(5, 'at home')] });
    window.receive({ type: 'views', session: 'other', views: [frame(3, 'elsewhere')] });
    window.receive({ type: 'views', session: 'unknown', views: [frame(9, 'stray')] });
    expect(homeView()).toBe('at home');
    expect(otherView()).toBe('elsewhere');
    expect(window.home.version('k')).toBe(5);
    expect(other.version('k')).toBe(3);
});

test('sends each request with its own session, and the home one wherever the window moves', async () => {
    const sent: (string | null)[] = [];
    globalThis.fetch = (async (_url: string, init: { headers: Record<string, string> }) => {
        sent.push(init.headers['X-ST-Session'] ?? null);
        return new Response(JSON.stringify({ ok: true, views: [] }));
    }) as typeof fetch;
    let home = 'first';
    const window = createWindow({ headers: () => ({ 'X-ST-Session': 'stale' }), home: () => home });
    const other = window.client('other');
    await window.home.send('x', {});
    await other.send('x', {});
    home = 'moved';
    await window.home.send('x', {});
    expect(sent).toEqual(['first', 'other', 'moved']);
    const view = createRoot(() => window.home.view<string>('k'));
    window.receive({ type: 'views', session: 'moved', views: [frame(1, 'followed')] });
    expect(view()).toBe('followed');
});

test("reopens each client's views on reconnect, telling a following client's chat", async () => {
    const asked: { session: string | null; type: string }[] = [];
    globalThis.fetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
        const { type } = JSON.parse(init.body) as Sent;
        const session = init.headers['X-ST-Session'] ?? null;
        asked.push({ session, type });
        const views = type === 'view.open' ? [frame(1, `fresh ${session ?? ''}`)] : [];
        return new Response(JSON.stringify({ ok: true, views }));
    }) as typeof fetch;
    const window = createWindow({ headers: () => ({}), home: () => 'home' });
    const other = window.client('other');
    const old = window.follow(
        () => 'chat',
        () => ({ avatar: 'cara.png' }),
    );
    const homeView = createRoot(() => window.home.view<string>('k'));
    const otherView = createRoot(() => other.view<string>('k'));
    const oldView = createRoot(() => old.view<string>('k'));
    window.receive({ type: 'views', session: 'home', views: [frame(1_000_000, 'old home')] });
    window.receive({ type: 'views', session: 'other', views: [frame(1_000_000, 'old other')] });
    window.receive({ type: 'views', session: 'chat', views: [frame(1_000_000, 'old chat')] });
    await turn();
    asked.length = 0;
    await window.reconnected();
    expect(asked.filter((a) => a.session === 'home').map((a) => a.type)).toEqual(['view.open']);
    expect(asked.filter((a) => a.session === 'other').map((a) => a.type)).toEqual(['view.open']);
    expect(asked.filter((a) => a.session === 'chat').map((a) => a.type)).toEqual(['chat.open', 'view.open']);
    expect(homeView()).toBe('fresh home');
    expect(otherView()).toBe('fresh other');
    expect(oldView()).toBe('fresh chat');
});

test('a following client acts for and takes the pushes of the session it follows', async () => {
    const sent: (string | null)[] = [];
    globalThis.fetch = (async (_url: string, init: { headers: Record<string, string> }) => {
        sent.push(init.headers['X-ST-Session'] ?? null);
        return new Response(JSON.stringify({ ok: true, views: [] }));
    }) as typeof fetch;
    let followed = 'home';
    const window = createWindow({ headers: () => ({}), home: () => 'home' });
    const old = window.follow(
        () => followed,
        () => null,
    );
    const view = createRoot(() => old.view<string>('k'));
    window.receive({ type: 'views', session: 'home', views: [frame(1, 'at home')] });
    expect(view()).toBe('at home');
    followed = 'chat';
    await old.send('x', {});
    window.receive({ type: 'views', session: 'home', views: [frame(2, 'home only')] });
    window.receive({ type: 'views', session: 'chat', views: [frame(3, 'in the chat')] });
    expect(view()).toBe('in the chat');
    expect(sent.at(-1)).toBe('chat');
});

test('writes with one request in flight per key, sending only the newest value after it answers', async () => {
    const asked = heldServer();
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    client.write('box.write', 'box', 'a');
    client.write('box.write', 'box', 'ab');
    client.write('box.write', 'box', 'abc');
    client.write('note.write', 'note', 'n');
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a', 'n']);
    asked[0]?.answer({ ok: true, views: [] });
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a', 'n', 'abc']);
    asked[1]?.answer({ ok: true, views: [] });
    asked[2]?.answer({ ok: true, views: [] });
    await turn();
    client.write('box.write', 'box', 'abc');
    await turn();
    expect(asked).toHaveLength(3);
    expect(await client.flush()).toBe(true);
});

test('sends nothing more when the newest value is the one in flight', async () => {
    const asked = heldServer();
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    client.write('box.write', 'box', 'a');
    client.write('box.write', 'box', 'ab');
    client.write('box.write', 'box', 'a');
    await turn();
    asked[0]?.answer({ ok: true, views: [] });
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a']);
});

test('flushes once the newest value is answered, sending again one the server did not take', async () => {
    const asked = heldServer();
    const client = createClient({ headers: () => ({}), session: () => 'session' });
    client.write('box.write', 'box', 'a');
    client.write('box.write', 'box', 'ab');
    let flushed: boolean | null = null;
    void client.flush().then((taken) => {
        flushed = taken;
    });
    await turn();
    asked[0]?.answer({ ok: true, views: [] });
    await turn();
    expect(flushed).toBe(null);
    asked[1]?.answer({ ok: false, error: 'busy', views: [] });
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a', 'ab', 'ab']);
    asked[2]?.answer({ ok: true, views: [] });
    await turn();
    expect(flushed).toBe(true);
});
