import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { AnyPreset, PresetsView } from '../protocol.ts';
import { PICKER_SHOWN, PagePresets } from './PagePresets.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const preset = (key: string, name: string, settings: Record<string, unknown>): AnyPreset => ({
    key,
    name,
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
    levels: { level: string; name: string | null }[];
    places: Record<string, string[]>;
    switches: Record<string, string>;
    range: { from: string; to: string };
};

function mount(switches: Record<string, string>, members = ['connection/type', 'connection/model', 'connection/url']) {
    const [settings, setSettings] = createSignal<Settings>({
        levels: [
            { level: 'default', name: null },
            { level: 'user', name: null },
            { level: 'chat', name: null },
        ],
        places: { [PLACE]: members },
        switches,
        range: { from: 'default', to: 'chat' },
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
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'settings-connection',
                        session: () => 's',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <PagePresets place={PLACE} storage={null} />
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, setSettings };
}

const type = (host: HTMLElement, text: string) => {
    const input = host.querySelector<HTMLInputElement>('.page-presets-search')!;
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flush();
};
const optionNames = () =>
    [...document.querySelectorAll<HTMLElement>('.st-autocomplete-menu [role="option"]')].map(
        (option) => option.textContent,
    );
const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    flush();
};

test('switches on the picked preset at the top of the range and switches off the other one on there', async () => {
    const { host, sent } = mount({ 'preset:local': 'chat', 'preset:p3': 'user' });
    expect(host.querySelector('.page-presets-on')?.textContent).toBe('Local on at Chat');
    expect(host.querySelector('.page-presets-elsewhere')?.textContent).toBe('Server 3 on at User');

    type(host, 'clau');
    expect(optionNames()).toEqual(['Claude']);
    document.querySelector<HTMLElement>('.st-autocomplete-menu [role="option"]')!.click();
    await settle();
    expect(sent).toEqual([
        { type: 'settings.switch', payload: { level: 'preset:claude', on: true } },
        { type: 'settings.switch', payload: { level: 'preset:local', on: false } },
    ]);
});

test('lists only the presets of the page, a few at a time', () => {
    const { host } = mount({});
    expect(host.querySelector('.page-presets-none')?.textContent).toBe('No preset on at Chat');
    type(host, '');
    expect(optionNames()).toHaveLength(PICKER_SHOWN);
    expect(document.querySelector('.st-autocomplete-menu [role="status"]')?.textContent).toBe(
        'More presets match; type to narrow.',
    );
    type(host, 'warm');
    expect(optionNames()).toEqual([]);
    type(host, 'server 42');
    expect(optionNames()).toEqual(['Server 42']);
});

test('is hidden on a page offering no preset', () => {
    const { host } = mount({}, ['appearance/font_scale']);
    expect(host.querySelector('.page-presets')).toBeNull();
});
