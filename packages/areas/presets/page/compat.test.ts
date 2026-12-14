import { createWindow } from '@st/page/client';
import { rootKey } from '@st/protocol';
import type { PageWindow } from '@st/page/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { FAMILIES, VIEW } from '../protocol.ts';
import type { PresetsView } from '../protocol.ts';
import { presetsCompat } from './compat.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

// The view read whole, as push `seq` of the window's one connection.
const show = (page: PageWindow, seq: number, value: PresetsView) => {
    page.receive({
        type: 'views',
        conn: 'c',
        seq,
        entities: [{ k: rootKey('session', VIEW), h: String(seq), v: { value } }],
        drop: [],
        read: { [rootKey('session', VIEW)]: seq },
    });
};

test('sends the legacy boundary independent snapshots in version order', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, at: null }))) as typeof fetch;
    const page = createWindow({ headers: () => ({}), home: () => 'session' });
    const client = page.home;
    const seen: PresetsView[] = [];
    const compat = presetsCompat(client, {
        sync: async (view) => {
            // This throws on a proxy and demonstrates that legacy mutation cannot write into the server view.
            seen.push(structuredClone(view));
            view.openai.presets[0]!.data['temperature'] = 99;
        },
        prepareImport: (_family, data) => data,
        connectionPicked: async () => {},
    });
    const value = Object.fromEntries(
        FAMILIES.map((family) => [
            family,
            {
                selected: 'A',
                presets: [{ name: 'A', data: { temperature: 1 } }],
            },
        ]),
    ) as unknown as PresetsView;
    value.settingsHashes = {};
    show(page, 1, value);
    await compat.settled();
    expect(seen).toHaveLength(1);
    expect(client.view<PresetsView>(VIEW)()?.openai.presets[0]?.data['temperature']).toBe(1);
    const next = structuredClone(value);
    next.openai.selected = 'B';
    show(page, 2, next);
    show(page, 1, value);
    await compat.settled();
    expect(seen.map((view) => view.openai.selected)).toEqual(['A', 'B']);
});

test('waits for views queued during an async backend apply', async () => {
    const page = createWindow({ headers: () => ({}), home: () => 'session' });
    const client = page.home;
    let first!: () => void;
    let second!: () => void;
    const applied: string[] = [];
    const compat = presetsCompat(client, {
        sync: async (view) => {
            applied.push(view.openai.selected);
            await new Promise<void>((resolve) => {
                if (view.openai.selected === 'A') first = resolve;
                else second = resolve;
            });
        },
        prepareImport: (_family, data) => data,
        connectionPicked: async () => {},
    });
    const value = Object.fromEntries(
        FAMILIES.map((family) => [family, { selected: 'A', presets: [] }]),
    ) as unknown as PresetsView;
    value.settingsHashes = {};
    show(page, 1, value);
    await vi.waitFor(() => expect(applied).toEqual(['A']));
    let done = false;
    const waiting = compat.settled().then(() => {
        done = true;
    });
    const next = structuredClone(value);
    next.openai.selected = 'B';
    show(page, 2, next);
    first();
    await vi.waitFor(() => expect(applied).toEqual(['A', 'B']));
    expect(done).toBe(false);
    second();
    await waiting;
    expect(done).toBe(true);
});
