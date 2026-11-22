import { createMemo, createRoot } from 'solid-js';
import { afterEach, expect, test } from 'vite-plus/test';
import { createClient } from '../src/client.ts';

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
    const client = createClient({ headers: () => ({}) });
    const view = createRoot(() => client.view<{ id: string; name: string }>('k'));
    client.receive({ type: 'views', views: [frame(1, { id: 'a', name: 'First' })] });
    client.receive({ type: 'views', views: [frame(2, { id: 'b', name: 'Second' })] });
    expect(view()).toEqual({ id: 'b', name: 'Second' });
});

test('applies patches in a batch and rejects older frames', () => {
    server(() => ({ ok: true, views: [] }));
    const client = createClient({ headers: () => ({}) });
    const view = createRoot(() => client.view<{ count: number; kept: boolean }>('k'));
    client.receive({
        type: 'views',
        views: [
            frame(5, { count: 1, kept: true }),
            { key: 'k', version: 6, patch: { count: 2 } },
            frame(3, { count: 0, kept: false }),
        ],
    });
    expect(view()).toEqual({ count: 2, kept: true });
    expect(client.version('k')).toBe(6);
});

test('keeps the newest view version regardless of arrival order', async () => {
    server(() => ({ ok: true, views: [frame(5, 'five')] }));
    const client = createClient({ headers: () => ({}) });
    const view = createRoot(() => client.view<string>('k'));
    await client.send('x', {});
    expect(view()).toBe('five');
    client.receive({ type: 'views', views: [frame(3, 'three')] });
    expect(view()).toBe('five');
    client.receive({ type: 'views', views: [frame(7, 'seven')] });
    expect(view()).toBe('seven');
});

test('resends its chat and views after a reconnect', async () => {
    const sent = server((body) =>
        body.type === 'view.open' ? { ok: true, views: [frame(1, 'fresh')] } : { ok: true, views: [] },
    );
    const client = createClient({ headers: () => ({}) });
    const view = createRoot(() => client.view<string>('k'));
    client.receive({ type: 'views', views: [frame(1_000_000, 'before the restart')] });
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
    const client = createClient({ headers: () => ({}) });
    expect(await client.send('x', {})).toEqual({ ok: false, error: "The server can't be reached." });
    server(() => ({ nonsense: true }));
    expect(await client.send('x', {})).toMatchObject({ ok: false });
});

test('keeps the views of a rejection', async () => {
    server(() => ({ ok: false, error: 'no', views: [frame(9, 'as it is')] }));
    const client = createClient({ headers: () => ({}) });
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
    const client = createClient({ headers: () => ({}) });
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
    const client = createClient({ headers: () => ({}) });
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
    const client = createClient({ headers: () => ({}) });
    const viewText = createRoot(() =>
        createMemo(() => (client.version('k') > 0 ? client.view<string>('k')() : 'none')),
    );
    expect(await client.send('x', {})).toEqual({ ok: true });
    expect(viewText()).toBe('none');
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(viewText()).toBe('later');
});
