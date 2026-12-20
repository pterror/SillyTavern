import { render } from '@solidjs/web';
import { data } from '@st/protocol/test-data';
import { flush } from 'solid-js';
import { afterEach, expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { AnyPreset, PresetGroup, PresetsView } from '../protocol.ts';
import { PresetList } from './PresetList.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const preset = (key: string, name: string, group: PresetGroup): AnyPreset => ({
    key,
    name: data(name),
    group,
    settings: {},
    statements: [{ set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 0.7 }],
});

function mount(storage: Storage | null = null) {
    const presets: PresetsView = {
        all: [
            preset('chatml', 'ChatML', 'template'),
            preset('gemma', 'Gemma 4', 'sampling'),
            ...Array.from({ length: 60 }, (_, index) => preset(`p${index}`, `Custom ${index}`, 'sampling')),
        ],
        builtIn: [{ id: 'instruct/Llama 3', name: 'Llama 3', label: 'Instruct' }],
    };
    const settings = {
        levels: [
            { level: 'default', name: null },
            { level: 'preset:gemma', name: 'Gemma 4', on: true },
            { level: 'user', name: null },
            { level: 'chat', name: null },
        ],
        switches: { 'preset:gemma': 'user' },
        range: { from: 'default', to: 'chat' },
    };
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return { ok: true };
        },
        view: <T,>(name: string) => (() => (name === 'presets' ? presets : settings)) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const shown: string[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'presets',
                        session: () => 's',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <PresetList
                        storage={storage}
                        statements={(level, statements) => {
                            shown.push(`${level}:${statements.length}`);
                            return <div class="statements-editor" />;
                        }}
                    />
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
    return { host, sent, shown };
}

const rows = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLElement>('.presets-row')].map(
        (row) => row.querySelector('.presets-row-name')?.textContent,
    );

test('shows collapsed groups of one-line rows under a focused search, each row naming where it is on', async () => {
    const { host, sent, shown } = mount(window.localStorage);
    window.localStorage.removeItem('presets/recent');
    await Promise.resolve();
    expect(document.activeElement).toBe(host.querySelector('.presets-search'));
    expect(
        [...host.querySelectorAll('.presets-group-toggle')].map((toggle) => [
            toggle.textContent,
            toggle.getAttribute('aria-expanded'),
        ]),
    ).toEqual([
        ['Sampling61', 'false'],
        ['Template1', 'false'],
    ]);
    expect(rows(host)).toEqual([]);

    const search = host.querySelector<HTMLInputElement>('.presets-search')!;
    search.value = 'gem';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    flush();
    expect(rows(host)).toEqual(['Gemma 4']);
    const row = host.querySelector<HTMLElement>('.presets-row')!;
    expect(row.querySelector('[data-level]')?.getAttribute('data-level')).toBe('user');

    row.click();
    flush();
    expect(shown.at(-1)).toBe('preset:gemma:1');
    expect(host.querySelector('.presets-detail-switch')?.textContent).toContain('Switched on at');
    host.querySelector<HTMLButtonElement>('.presets-switch-on')!.click();
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(sent.at(-1)).toEqual({ type: 'settings.switch', payload: { level: 'preset:gemma', on: true } });

    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    flush();
    expect(
        [...host.querySelectorAll<HTMLElement>('.presets-recent .presets-row-name')].map((name) => name.textContent),
    ).toEqual(['Gemma 4']);
});

test('creates a preset started from one of the presets or a built-in one', async () => {
    const { host, sent } = mount();
    host.querySelector<HTMLButtonElement>('[aria-label="New preset"]')!.click();
    flush();
    const options = [...host.querySelectorAll('.presets-create-from optgroup')].map((group) => [
        group.getAttribute('label'),
        group.querySelectorAll('option').length,
    ]);
    expect(options).toEqual([
        ['Your presets', 62],
        ['Built-in', 1],
    ]);
    const name = host.querySelector<HTMLInputElement>('.presets-create-name')!;
    name.value = 'Mine';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    const from = host.querySelector<HTMLSelectElement>('.presets-create-from')!;
    from.value = 'preset:chatml';
    from.dispatchEvent(new Event('change', { bubbles: true }));
    flush();
    host.querySelector<HTMLButtonElement>('.presets-create [type="submit"]')!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.at(-1)).toEqual({ type: 'presets.all.create', payload: { name: 'Mine', from: 'preset:chatml' } });

    await new Promise((resolve) => setTimeout(resolve));
    flush();
    host.querySelector<HTMLButtonElement>('[aria-label="New preset"]')!.click();
    flush();
    const again = host.querySelector<HTMLInputElement>('.presets-create-name')!;
    again.value = 'Llama mine';
    again.dispatchEvent(new Event('input', { bubbles: true }));
    const source = host.querySelector<HTMLSelectElement>('.presets-create-from')!;
    source.value = 'builtIn:instruct/Llama 3';
    source.dispatchEvent(new Event('change', { bubbles: true }));
    flush();
    host.querySelector<HTMLButtonElement>('.presets-create [type="submit"]')!.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.at(-1)).toEqual({
        type: 'presets.all.create',
        payload: { name: 'Llama mine', builtIn: 'instruct/Llama 3' },
    });
});
