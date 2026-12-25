import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { nameOf, press, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { Data } from '@st/protocol/text';
import type { RecentKeys } from '../../listing.ts';
import type { AnyPreset, PresetsView } from '../../protocol.ts';
import { PagePresets } from '../PagePresets.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const preset = (key: string, name: string, settings: Record<string, unknown>): AnyPreset => ({
    key,
    name: data(name),
    group: 'connection',
    settings,
    statements: [],
});

const PLACE = 'page/connection';
const all = [
    preset('local', 'Local', { 'connection/type': 'llamacpp' }),
    preset('claude', 'Claude', { 'connection/type': 'claude', 'connection/model': 'opus' }),
    preset('warm', 'Warm', { 'chat/temperature': 1.2 }),
    ...Array.from({ length: 50 }, (_, index) => preset(`p${index}`, `Server ${index}`, { 'connection/url': 'x' })),
];

type Settings = {
    levels: { level: string; name: Data | null }[];
    places: Record<string, string[]>;
    switches: Record<string, string>;
    range: { from: string; to: string };
};

function mount(
    switches: Record<string, string>,
    members = ['connection/type', 'connection/model', 'connection/url'],
    recentKeys: string[] = [],
) {
    const [settings] = createSignal<Settings>({
        levels: [
            { level: 'default', name: null },
            { level: 'user', name: null },
            { level: 'here', name: null },
        ],
        places: { [PLACE]: members },
        switches,
        range: { from: 'default', to: 'here' },
    });
    const presets: PresetsView = { all, builtIn: [] };
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return { ok: true };
        },
        view: <T,>(name: string) => (name === 'presets' ? () => presets : settings) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    let keys = recentKeys;
    const recent: RecentKeys = {
        read: () => keys,
        use: (key) => {
            keys = [key, ...keys.filter((other) => other !== key)];
            return keys;
        },
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <TabProvider
                value={{
                    id: 'settings-connection',
                    session: () => 's',
                    client,
                    active: () => true,
                    openPage: async () => ({ error: 'no tabs' }),
                }}
            >
                {toElement(viewOf(PagePresets, { place: PLACE, recent }))}
            </TabProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, recentKeys: () => keys };
}

const notes = (host: HTMLElement) => [...host.querySelectorAll('[data-kit=note]')].map((note) => note.textContent);
const picker = (host: HTMLElement) => host.querySelector<HTMLElement>('[role=combobox]')!;
const optionNames = (host: HTMLElement) =>
    [...host.querySelectorAll('[role=option]')].map((option) => option.textContent);

test('switches on the picked preset at the top of the range and switches off the other one on there', async () => {
    const { host, sent, recentKeys } = mount({ 'preset:local': 'here', 'preset:p3': 'user' });
    expect(notes(host)).toEqual(['Local on: From here on', 'Server 3 on: User']);
    expect(nameOf(picker(host))).toBe('Switch on a preset');
    type(picker(host), 'Claude');
    await vi.waitFor(() => expect(optionNames(host)).toEqual(['Claude']));
    press(picker(host), 'ArrowDown');
    press(picker(host), 'Enter');
    await vi.waitFor(() =>
        expect(sent).toEqual([
            { type: 'settings.switch', payload: { level: 'preset:claude', on: true } },
            { type: 'settings.switch', payload: { level: 'preset:local', on: false } },
        ]),
    );
    expect(recentKeys()).toEqual(['claude']);
});

test('lists only the presets of the page, the recent ones first', async () => {
    const { host } = mount({}, undefined, ['p42', 'warm']);
    expect(notes(host)).toEqual(['No preset on: From here on']);
    press(picker(host), 'ArrowDown');
    await vi.waitFor(() => expect(optionNames(host)[0]).toBe('Server 42'));
    expect(optionNames(host)).not.toContain('Warm');
});

test('lists the recent presets under a heading of their own, then each group, each preset once', async () => {
    const { host } = mount({}, undefined, ['p42']);
    press(picker(host), 'ArrowDown');
    await vi.waitFor(() => expect(host.querySelectorAll('[role=group]').length).toBe(2));
    const groups = [...host.querySelectorAll('[role=group]')];
    expect(groups.map(nameOf)).toEqual(['Recently used', 'Connection']);
    expect(groups[0]!.querySelector('[role=option]')?.textContent).toBe('Server 42');
    expect(optionNames(host).filter((name) => name === 'Server 42')).toHaveLength(1);
});

test('is hidden on a page offering no preset', () => {
    const { host } = mount({}, ['appearance/font_scale']);
    expect(host.querySelector('[data-kit]')).toBeNull();
});
