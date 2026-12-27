import { flush as flushSync } from 'solid-js';
import { createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { data } from '@st/protocol/test-data';
import { FIELDS, LIVE_VIEW, PLACES } from '../protocol.ts';
import type { LiveView, Predicate, SettingsView } from '../protocol.ts';
import { SETTINGS } from '../settings-index.js';
import type { Backend } from '../settings-index.js';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import { isVisible, offeredOptions } from './fields.tsx';
import { WorldInfoSettings } from './world-info.tsx';

// Mirrors `covers` in src/settings-cascade.js, evaluated against shipped metadata.
function covers(predicate: Predicate, meta: Record<string, unknown>): boolean {
    if (typeof predicate === 'boolean') return predicate;
    if ('and' in predicate) return predicate.and.every((p) => covers(p, meta));
    if ('or' in predicate) return predicate.or.some((p) => covers(p, meta));
    if ('not' in predicate) return !covers(predicate.not, meta);
    if ('has' in predicate) return predicate.has in meta;
    const value = meta[predicate.key];
    if ('equals' in predicate) return value === predicate.equals;
    return Array.isArray(value) && value.includes(predicate.contains);
}

const SHIPPED_PLACES = Object.fromEntries(
    Object.entries(PLACES).map(([id, predicate]) => [
        id,
        Object.keys(SETTINGS).filter((name) => covers(predicate, { ...SETTINGS[name], name })),
    ]),
);

function viewOf(over: Partial<SettingsView> = {}): SettingsView {
    return {
        places: SHIPPED_PLACES,
        touches: {},
        switches: {},
        cycles: [],
        statements: null,
        levels: [
            { level: 'default', name: null },
            { level: 'preset:p1', name: data('Warm'), on: true },
            { level: 'preset:p2', name: data('Cold'), on: false },
            { level: 'user', name: null },
            { level: 'device', name: data('Firefox on Linux') },
            { level: 'character', name: null },
            { level: 'here', name: null },
            { level: 'tab', name: null },
        ],
        range: { from: 'default', to: 'user' },
        values: {
            'chat/temperature': 1.2,
            'chat/names_behavior': 'default',
            'chat/show_thoughts': false,
            'chat/function_calling': true,
            'chat/assistant_impersonation': '',
        },
        sources: { 'chat/temperature': 'user' },
        counts: { user: 1, character: 3 },
        ranges: {},
        api: { main: 'openai', source: 'openai', textgen: '', backend: 'openai', mode: 'chat' },
        samplerSelects: {},
        withoutPlace: [],
        held: {
            connection: {},
            templates: { instruct: {}, context: {}, sysprompt: {}, reasoning: {} },
            apis: { nai_settings: {}, kai_settings: {} },
            completions: { oai_settings: {}, textgenerationwebui_settings: {} },
            theme: {},
            hashes: {},
        },
        ...over,
    };
}

const NO_LIVE: LiveView = { picks: {}, status: null };

function stand(
    view: SettingsView,
    settingChange: { ok: true } | { ok: false; error: string } = { ok: true },
    liveView: LiveView = NO_LIVE,
) {
    const [current, setCurrent] = createSignal<SettingsView>(view);
    const [live, setLive] = createSignal<LiveView>(liveView);
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return settingChange;
        },
        view: <T,>(name: string) => (name === LIVE_VIEW ? live : current) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    return { client, sent, setCurrent, setLive };
}

function mount(
    view: SettingsView,
    surface: () => JSX.Element,
    settingChange: { ok: true } | { ok: false; error: string } = { ok: true },
    liveView: LiveView = NO_LIVE,
    commands = testCommands(),
) {
    const stood = stand(view, settingChange, liveView);
    const host = document.createElement('div');
    host.id = 'openai_settings';
    document.body.append(host);
    render(
        () => (
            <UiProvider value={{ client: stood.client, ...commands, t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'old',
                        session: () => 's',
                        client: stood.client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    {surface()}
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    return { host, ...stood };
}

const field = (id: string) => {
    const found = FIELDS.find((f) => f.id === id);
    if (!found) throw new Error(id);
    return found;
};
const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
};

test('shows a field for the mode and backends it names', () => {
    const claude = { main: 'openai', source: 'claude', textgen: '', backend: 'claude', mode: 'chat' } as const;
    const llamacpp = {
        main: 'textgenerationwebui',
        source: '',
        textgen: 'llamacpp',
        backend: 'llamacpp',
        mode: 'text',
    } as const;
    expect(isVisible(field('temp_openai'), claude)).toBe(true);
    expect(isVisible(field('freq_pen_openai'), claude)).toBe(false);
    expect(isVisible(field('dry_multiplier_textgenerationwebui'), claude)).toBe(false);
    expect(isVisible(field('dry_multiplier_textgenerationwebui'), llamacpp)).toBe(true);
    expect(
        isVisible(field('top_k_textgenerationwebui'), {
            ...llamacpp,
            textgen: 'generic',
            backend: 'openai_compatible',
        }),
    ).toBe(false);
    expect(isVisible(field('amount_gen'), claude)).toBe(false);
    expect(isVisible(field('amount_gen'), llamacpp)).toBe(true);
});

test('offers an option only for the backends it names, and the one holding the value', () => {
    const values = (backend: Backend, value: unknown) =>
        offeredOptions(field('openai_reasoning_effort'), backend, value).map(({ option }) => option.value);
    expect(values('openai_compatible', 'auto')).toEqual(['auto', 'off', 'min', 'low', 'medium', 'high', 'max']);
    expect(values('xai', 'auto')).toEqual(['auto', 'min', 'low', 'medium', 'high', 'max']);
    expect(values('xai', 'off')).toEqual(['auto', 'off', 'min', 'low', 'medium', 'high', 'max']);
    expect(offeredOptions(field('openai_reasoning_effort'), 'xai', 'auto')[1]?.index).toBe(2);
});

const worldInfo = (values: Record<string, unknown> = {}) =>
    viewOf({
        values: {
            'world_info/depth': 2,
            'world_info/budget': 25,
            'world_info/min_activations': 0,
            'world_info/max_recursion_steps': 3,
            'world_info/character_strategy': 'character_first',
            'world_info/recursive': true,
            ...values,
        },
    });

test('renders every World Info field once with an edit each', async () => {
    const { host, sent, setCurrent } = mount(worldInfo(), () => <WorldInfoSettings />);
    const renderedFields = [...host.querySelectorAll('[data-field]')].map(
        (block) => block.getAttribute('data-field') ?? '',
    );
    expect(renderedFields.toSorted((one, other) => one.localeCompare(other))).toEqual(
        FIELDS.filter((f) => f.tags[0] === 'lorebooks')
            .map((f) => f.id)
            .toSorted((one, other) => one.localeCompare(other)),
    );
    const depth = host.querySelector<HTMLInputElement>('#wi_scan_depth');
    expect(depth?.value).toBe('2');
    expect(depth?.closest('label')?.textContent).toContain('Scan Depth');
    expect(host.querySelector<HTMLButtonElement>('#wi_character_strategy')?.value).toBe('character_first');
    expect(host.querySelector<HTMLInputElement>('#wi_recursive')?.checked).toBe(true);

    const least = host.querySelector<HTMLInputElement>('#wi_min_activations');
    if (!least || !depth) throw new Error('no control');
    least.value = '4';
    least.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    const strategy = host.querySelector<HTMLButtonElement>('#wi_character_strategy');
    if (!strategy) throw new Error('no strategy');
    strategy.focus();
    strategy.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    flushSync();
    await vi.waitFor(() =>
        expect(document.getElementById(strategy.getAttribute('aria-activedescendant') ?? '')?.textContent).toBe(
            'Global Lore First',
        ),
    );
    strategy.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    flushSync();
    flushSync();
    await settle();
    expect(sent).toEqual([
        { type: 'settings.set', payload: { setting: 'world_info/min_activations', level: 'user', value: 4 } },
        {
            type: 'settings.set',
            payload: { setting: 'world_info/character_strategy', level: 'user', value: 'global_first' },
        },
    ]);

    setCurrent(
        worldInfo({
            'world_info/min_activations': 4,
            'world_info/max_recursion_steps': 0,
        }),
    );
    flushSync();
    expect(host.querySelector<HTMLInputElement>('#wi_max_recursion_steps')?.value).toBe('0');
});
