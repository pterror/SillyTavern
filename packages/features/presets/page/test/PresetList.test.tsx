import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { Note } from '@st/kit';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, nameOf, press, settle, theOne, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { RecentKeys } from '../../listing.ts';
import type { AnyPreset, PresetGroup, PresetsView } from '../../protocol.ts';
import { PresetList } from '../PresetList.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const preset = (key: string, name: string, group: PresetGroup, settings: Record<string, unknown> = {}): AnyPreset => ({
    key,
    name: data(name),
    group,
    settings,
    statements: [],
});

const ALL = [
    preset('warm', 'Warm', 'sampling', { 'chat/temperature': 1.2 }),
    preset('cold', 'Cold', 'sampling', { 'chat/temperature': 0.2 }),
    preset('chatml', 'ChatML', 'template'),
    preset('local', 'Local', 'connection'),
];

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

function mount(options: { switches?: Record<string, string>; recent?: string[]; answer?: string } = {}) {
    const [presets] = createSignal<PresetsView>({
        all: ALL,
        builtIn: [{ id: 'instruct/Llama', name: data('Llama'), label: 'Instruct' }],
    });
    const [settings] = createSignal({
        levels: [
            { level: 'default', name: null },
            { level: 'user', name: null },
            { level: 'chat', name: data('Ivy') as Data | null },
        ],
        places: {},
        switches: options.switches ?? {},
        range: { from: 'default', to: 'chat' },
    });
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return options.answer === undefined ? { ok: true } : { ok: false, error: options.answer };
        },
        view: <T,>(name: string) => (name === 'presets' ? presets : settings) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    let keys = options.recent ?? [];
    const recent: RecentKeys = {
        read: () => keys,
        use: (key) => {
            keys = [key, ...keys.filter((other) => other !== key)];
            return keys;
        },
    };
    const drawnSettings: { level: string; values: unknown }[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <TabProvider
                    value={{
                        id: 'presets',
                        session: () => 's',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    {toElement(
                        viewOf(PresetList, {
                            settings: (level, values) => {
                                drawnSettings.push({ level, values });
                                return viewOf(Note, { text: text`Settings of ${level as Data}` });
                            },
                            recent,
                        }),
                    )}
                </TabProvider>
            </KitProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, drawnSettings, recentKeys: () => keys };
}

// The kit's Dialog refocuses its first widget a frame after opening, until interact's focus fix lands.
const opened = () => new Promise((done) => requestAnimationFrame(done));
const headings = (host: HTMLElement) => [...host.querySelectorAll('h1, h2, h3')].map((heading) => heading.textContent);
const list = (host: HTMLElement) => theOne(host, 'listbox', 'Presets');
const groups = (host: HTMLElement) =>
    [...list(host).querySelectorAll('[role=group]')].map((group) => [
        nameOf(group),
        byRole(group, 'option').map((option) => option.querySelector('[data-part=title]')?.textContent),
    ]);
const choose = (host: HTMLElement, key: string) => {
    const options = byRole(list(host), 'option');
    press(list(host), 'Home');
    for (const option of options) {
        if (option.querySelector(`[data-item="${key}"]`) !== null) break;
        press(list(host), 'ArrowDown');
    }
    press(list(host), ' ', { code: 'Space' });
};

test('lists the presets by kind, the recently used first, each badged with where it is on, and searches them', async () => {
    const { host } = mount({ recent: ['local'], switches: { 'preset:warm': 'user' } });
    expect(groups(host)).toEqual([
        ['Recently used', ['Local']],
        ['Sampling', ['Warm', 'Cold']],
        ['Template', ['ChatML']],
    ]);
    expect(list(host).querySelector('[data-item=warm] [data-kit=badge]')?.textContent).toBe('User');
    const search = theOne(host, 'searchbox', 'Search presets');
    type(search, 'o');
    press(search, 'Enter');
    await settle();
    expect(groups(host)).toEqual([
        ['Sampling', ['Cold']],
        ['Connection', ['Local']],
    ]);
});

test('a chosen preset shows where it is on, switches on at the top of the range, and draws its settings', async () => {
    const { host, sent, drawnSettings, recentKeys } = mount();
    expect(host.textContent).toContain('Choose a preset to see what it sets.');
    choose(host, 'warm');
    await settle();
    expect(headings(host)).toEqual(['Presets', 'Warm', 'What it sets']);
    expect(host.querySelector('[data-kit=facts]')?.textContent).toContain('Not for this tab');
    expect(drawnSettings.at(-1)).toEqual({ level: 'preset:warm', values: { 'chat/temperature': 1.2 } });
    expect(host.textContent).toContain('Settings of preset:warm');
    press(theOne(host, 'switch', 'On at Chat (Ivy)'), 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({ type: 'settings.switch', payload: { level: 'preset:warm', on: true } });
    expect(recentKeys()).toEqual(['warm']);
});

test('renames in the detail, and deletes once the dialog is answered', async () => {
    const { host, sent } = mount();
    choose(host, 'cold');
    await settle();
    const name = theOne(host, 'textbox', 'Name');
    type(name, 'Frost');
    press(name, 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({ type: 'presets.all.rename', payload: { name: 'Cold', to: 'Frost' } });
    press(theOne(host, 'button', 'Delete'), 'Enter');
    await settle();
    await opened();
    const dialog = theOne(document.body, 'dialog', 'Delete preset');
    expect(sent).toHaveLength(1);
    press(theOne(dialog, 'button', 'Delete'), 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({ type: 'presets.all.delete', payload: { name: 'Cold' } });
    await vi.waitFor(() => expect(byRole(document.body, 'dialog', 'Delete preset')).toHaveLength(0));
    expect(host.textContent).toContain('Choose a preset to see what it sets.');
});

test('creates a preset from a built-in one, refusing a taken name', async () => {
    const { host, sent } = mount();
    press(theOne(host, 'button', 'New preset'), 'Enter');
    await settle();
    await opened();
    const dialog = theOne(document.body, 'dialog', 'New preset');
    const name = theOne(dialog, 'textbox', 'Name');
    type(name, 'Warm');
    press(name, 'Enter');
    press(theOne(dialog, 'button', 'Create'), 'Enter');
    await settle();
    expect(dialog.textContent).toContain('A preset with that name already exists.');
    expect(sent).toEqual([]);
    type(name, 'Mine');
    press(name, 'Enter');
    const from = theOne(dialog, 'combobox', 'Start from');
    type(from, 'Llama');
    await vi.waitFor(() => expect(byRole(document.body, 'option', 'Llama (Instruct)')).toHaveLength(1));
    press(from, 'ArrowDown');
    press(from, 'Enter');
    await settle();
    press(theOne(dialog, 'button', 'Create'), 'Enter');
    await settle();
    expect(sent).toEqual([{ type: 'presets.all.create', payload: { name: 'Mine', builtIn: 'instruct/Llama' } }]);
    await vi.waitFor(() => expect(byRole(document.body, 'dialog', 'New preset')).toHaveLength(0));
});

test('a refused switch is taken back and its reason shown at the switch', async () => {
    const { host } = mount({ answer: 'No room' });
    choose(host, 'warm');
    await settle();
    const on = theOne(host, 'switch', 'On at Chat (Ivy)');
    press(on, 'Enter');
    await vi.waitFor(() => expect(host.textContent).toContain('Not done: No room'));
    expect(on.getAttribute('aria-checked')).toBe('false');
});
