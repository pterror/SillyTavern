import { flush as flushSync } from 'solid-js';
import { createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { FIELDS, LIVE_VIEW, PLACES } from '../protocol.ts';
import type { LiveView, Predicate, SettingsView } from '../protocol.ts';
import { SETTINGS } from '../settings-index.js';
import type { Backend, Mode } from '../settings-index.js';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import { LevelSlider } from './LevelSlider.tsx';
import { CcOptions, CcSamplers, CcUtility } from './cc.tsx';
import { TgSamplers, TgTop } from './tg.tsx';
import { CommonLengths } from './common.tsx';
import type { Support } from './cc.tsx';
import { isVisible, offeredOptions } from './fields.tsx';
import { WorldInfoSettings } from './world-info.tsx';
import { SettingsPage } from './SettingsPage.tsx';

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
            { level: 'preset:p1', name: 'Warm', on: true },
            { level: 'preset:p2', name: 'Cold', on: false },
            { level: 'user', name: null },
            { level: 'device', name: 'Firefox on Linux' },
            { level: 'character', name: null },
            { level: 'chat', name: null },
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

const support = () => ({ functionCalling: true, image: false, video: false, audio: false }) satisfies Support;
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

test("marks the chat's level and dims what the range leaves unset", () => {
    const character = mount(
        viewOf({ range: { from: 'default', to: 'character' }, sources: { 'chat/temperature': 'character' } }),
        () => <CcSamplers />,
    );
    const block = character.host.querySelector('[data-field="temp_openai"]');
    expect(block?.getAttribute('data-settings-level')).toBe('character');
    block?.querySelector<HTMLButtonElement>('.settings_unset')?.click();
    flushSync();
    expect(character.sent.at(-1)).toEqual({
        type: 'settings.unset',
        payload: { setting: 'chat/temperature', level: 'character' },
    });

    const above = mount(viewOf({ range: { from: 'user', to: 'character' }, sources: {} }), () => <CcSamplers />);
    expect(above.host.querySelector('[data-field="temp_openai"]')?.getAttribute('data-settings-level')).toBe('unset');

    const chat = mount(
        viewOf({ range: { from: 'default', to: 'chat' }, sources: { 'chat/temperature': 'chat' } }),
        () => <CcSamplers />,
    );
    chat.host.querySelector<HTMLButtonElement>('[data-field="temp_openai"] .settings_unset')?.click();
    flushSync();
    expect(chat.sent.at(-1)).toEqual({
        type: 'settings.unset',
        payload: { setting: 'chat/temperature', level: 'chat' },
    });

    const user = mount(viewOf(), () => <CcSamplers />);
    expect(user.host.querySelector('[data-field="temp_openai"] .settings_unset')).toBeNull();
});

test('sends an edit and reverts a rejected one with its reason', async () => {
    const { host, sent } = mount(viewOf(), () => <CcSamplers />, { ok: false, error: 'Temperature: at most 2' });
    const temp = host.querySelector<HTMLInputElement>('#temp_counter_openai');
    if (!temp) throw new Error('no control');
    temp.value = '1.9';
    temp.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    await settle();
    expect(sent).toEqual([
        { type: 'settings.set', payload: { setting: 'chat/temperature', level: 'user', value: 1.9 } },
    ]);
    expect(temp.value).toBe('1.2');
    expect(host.querySelector('.settings_error')?.textContent).toBe('Temperature: at most 2');
});

test('updates dependent fields from their source value', () => {
    const { host, setCurrent } = mount(
        viewOf({ api: { main: 'openai', source: 'claude', textgen: '', backend: 'claude', mode: 'chat' } }),
        () => <CcOptions support={support} />,
    );
    expect(host.querySelector<HTMLSelectElement>('#tool_reasoning_mode')).toBeNull();
    expect(host.querySelector('#claude_function_prefill_warning')).toBeNull();
    setCurrent(
        viewOf({
            api: { main: 'openai', source: 'claude', textgen: '', backend: 'claude', mode: 'chat' },
            values: { ...viewOf().values, 'chat/assistant_impersonation': 'Sure,' },
        }),
    );
    flushSync();
    expect(host.querySelector('#claude_function_prefill_warning')).not.toBeNull();

    setCurrent(
        viewOf({ api: { main: 'openai', source: 'openrouter', textgen: '', backend: 'openrouter', mode: 'chat' } }),
    );
    flushSync();
    expect(host.querySelector<HTMLSelectElement>('#tool_reasoning_mode')?.disabled).toBe(true);
    expect(host.querySelector('#openrouter_interleaved_thinking_disabled_hint')).not.toBeNull();
});

test('sets the default from the restore button', () => {
    const { host, sent } = mount(viewOf(), () => <CcUtility />);
    host.querySelector<HTMLElement>('#wi_format_restore')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.reset', payload: { setting: 'chat/wi_format', level: 'user' } });
});

test('sends the range from the slider, which has a stop for each level the tab has but no preset', () => {
    const { host, sent } = mount(viewOf(), () => <LevelSlider />);
    expect(
        [...host.querySelectorAll('.settings_level_label')].map((label) => label.getAttribute('data-level')),
    ).toEqual(['default', 'user', 'device', 'character', 'chat', 'tab']);
    expect(host.querySelector('[data-level="device"]')?.textContent).toBe('This device (Firefox on Linux)');
    expect(host.querySelector('[data-level="character"] .settings_level_count')?.textContent).toBe('3');
    const to = host.querySelector<HTMLInputElement>('.settings_level_to');
    if (!to) throw new Error('no slider');
    to.value = '3';
    to.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.range', payload: { from: 'default', to: 'character' } });
});

test("shows a preset's values at the stop switching it on, and reads its presets with a stop", () => {
    const view = viewOf({
        switches: { 'preset:p1': 'user' },
        counts: { user: 1, 'preset:p1': 2, character: 3 },
        sources: { 'chat/temperature': 'preset:p1' },
    });
    const { host, sent } = mount(view, () => (
        <>
            <LevelSlider />
            <CcSamplers />
        </>
    ));
    expect(host.querySelector('[data-level="user"] .settings_level_count')?.textContent).toBe('3');
    expect(host.querySelector('[data-level="user"]')?.getAttribute('title')).toBe('Presets switched on here: Warm');
    const block = host.querySelector('[data-field="temp_openai"]');
    expect(block?.getAttribute('data-settings-level')).toBe('user');
    expect(block?.getAttribute('title')).toBe('User · from Warm');
    const from = host.querySelector<HTMLInputElement>('.settings_level_from');
    if (!from) throw new Error('no slider');
    from.value = '1';
    from.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.range', payload: { from: 'preset:p1', to: 'user' } });
});

test('rerenders the panel from a new view', () => {
    const { host, setCurrent } = mount(viewOf(), () => <CcSamplers />);
    setCurrent(viewOf({ values: { 'chat/temperature': 0.4 } }));
    flushSync();
    expect(host.querySelector<HTMLInputElement>('#temp_openai')?.value).toBe('0.4');
});

const textgen = (over: Partial<SettingsView> = {}) =>
    viewOf({
        api: { main: 'textgenerationwebui', source: 'openai', textgen: 'llamacpp', backend: 'llamacpp', mode: 'text' },
        values: {
            'text/temp': 0.7,
            'text/top_a': 0,
            'text/min_p': 0,
            'text/json_schema': null,
        },
        ...over,
    });

test('shows text generation fields for their backends unless samplers decide', () => {
    const { host, setCurrent } = mount(textgen(), () => <TgSamplers />);
    expect(host.querySelector('#temp_textgenerationwebui')).not.toBeNull();
    expect(host.querySelector('#top_a_textgenerationwebui')).toBeNull();
    setCurrent(textgen({ samplerSelects: { llamacpp: { manual: true, visible: ['top_a'] } } }));
    flushSync();
    expect(host.querySelector('#top_a_textgenerationwebui')).not.toBeNull();
    expect(host.querySelector('#temp_textgenerationwebui')).toBeNull();
    setCurrent(textgen({ samplerSelects: { llamacpp: { manual: false, visible: ['top_a'] } } }));
    flushSync();
    expect(host.querySelector('#top_a_textgenerationwebui')).toBeNull();
});

test('sends neutralize as one action', () => {
    const { host, sent } = mount(textgen(), () => <TgTop />);
    host.querySelector<HTMLElement>('#samplerResetButton')?.click();
    flushSync();
    expect(sent).toEqual([{ type: 'settings.neutralize', payload: {} }]);
});

test('sends a JSON schema parsed and keeps invalid text unsent', async () => {
    const { host, sent } = mount(textgen(), () => <TgSamplers />);
    const area = host.querySelector<HTMLTextAreaElement>('#tabby_json_schema');
    if (!area) throw new Error('no schema');
    area.value = '{ "type": "object" ';
    area.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    await settle();
    expect(sent).toEqual([]);
    expect(area.value).toBe('{ "type": "object" ');
    area.value = '{ "type": "object" }';
    area.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    await settle();
    expect(sent).toEqual([
        {
            type: 'settings.set',
            payload: { setting: 'text/json_schema', level: 'user', value: { type: 'object' } },
        },
    ]);
});

test('shows the shared lengths for the text APIs', () => {
    const view = (main: string, backend: Backend, mode: Mode) =>
        viewOf({
            api: { main, source: 'openai', textgen: 'llamacpp', backend, mode },
            values: { amount_gen: 300, max_context: 4096, max_context_unlocked: false },
        });
    const { host, setCurrent } = mount(view('kobold', 'kobold', 'text'), () => <CommonLengths />);
    expect(host.querySelector<HTMLInputElement>('#amount_gen_counter')?.value).toBe('300');
    expect(host.querySelector('#streaming_kobold')).not.toBeNull();
    expect(host.querySelector('#streaming_novel')).toBeNull();
    setCurrent(view('novel', 'novel', 'text'));
    flushSync();
    expect(host.querySelector('#streaming_novel')).not.toBeNull();
    setCurrent(view('openai', 'openai', 'chat'));
    flushSync();
    expect(host.querySelector('#amount_gen')).toBeNull();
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
    expect(depth?.closest('label')?.textContent).toContain('Scan depth');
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
            'Global lore first',
        ),
    );
    strategy.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    flushSync();
    host.querySelector<HTMLInputElement>('#wi_overflow_alert')?.click();
    flushSync();
    await settle();
    expect(sent).toEqual([
        { type: 'settings.set', payload: { setting: 'world_info/min_activations', level: 'user', value: 4 } },
        {
            type: 'settings.set',
            payload: { setting: 'world_info/character_strategy', level: 'user', value: 'global_first' },
        },
        { type: 'settings.set', payload: { setting: 'world_info/overflow_alert', level: 'user', value: true } },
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

test("lists the top level's statements, moving and removing one as it was shown", () => {
    const first = { set: { key: 'name', equals: 'chat/top_p' }, aspect: 'value', value: 0.5 };
    const second = {
        set: {
            or: [
                { key: 'name', equals: 'chat/temperature' },
                { key: 'name', equals: 'chat/top_k' },
            ],
        },
        aspect: 'on:preset:p1',
        value: true,
    };
    const { host, sent } = mount(viewOf({ statements: [first, second] }), () => <LevelSlider />);
    host.querySelector<HTMLElement>('.settings_statements_toggle')?.click();
    flushSync();
    const rows = [...host.querySelectorAll('.settings_statement')];
    expect(rows.map((row) => row.querySelector('.settings_statement_set')?.textContent)).toEqual([
        'chat/top_p',
        'chat/temperature, chat/top_k',
    ]);
    rows[0]!.querySelector<HTMLElement>('.settings_statement_down')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.statements.move', payload: { from: 0, to: 1, saw: first } });
    rows[1]!.querySelector<HTMLElement>('.settings_statement_remove')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.statements.remove', payload: { at: 1, saw: second } });
    const input = (selector: string, value: string) => {
        const element = host.querySelector<HTMLInputElement>(selector)!;
        element.value = value;
        element.dispatchEvent(new Event('input', { bubbles: true }));
    };
    input('.settings_statement_new_set', 'chat/top_a');
    input('.settings_statement_new_value', 'warm');
    flushSync();
    host.querySelector<HTMLElement>('.settings_statement_new')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({
        type: 'settings.statements.add',
        payload: { statement: { set: { key: 'name', equals: 'chat/top_a' }, aspect: 'value', value: 'warm' } },
    });
});

test("states for the settings selected: the place's predicate for all shown, else their names", () => {
    const { host, sent } = mount(viewOf(), () => <CcSamplers />);
    host.querySelector<HTMLElement>('.settings_select_toggle')?.click();
    flushSync();
    host.querySelector<HTMLInputElement>('.settings_pick_all')?.click();
    flushSync();
    const value = host.querySelector<HTMLInputElement>('.settings_state_value')!;
    value.value = '0.7';
    value.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    host.querySelector<HTMLElement>('.settings_state')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({
        type: 'settings.statements.add',
        payload: { statement: { set: PLACES['ccSamplers'], aspect: 'value', value: 0.7 } },
    });
    host.querySelector<HTMLInputElement>('[data-pick="chat/top_p"]')?.click();
    flushSync();
    host.querySelector<HTMLElement>('.settings_state')?.click();
    flushSync();
    const set = (sent.at(-1)!.payload as { statement: { set: { or: { equals: string }[] } } }).statement.set;
    expect(set.or.map((p) => p.equals)).not.toContain('chat/top_p');
    expect(set.or.map((p) => p.equals)).toContain('chat/temperature');
    const key = host.querySelector<HTMLInputElement>('.settings_meta_key')!;
    key.value = 'tags';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    host.querySelector<HTMLElement>('.settings_meta')?.click();
    flushSync();
    expect((sent.at(-1)!.payload as { statement: { aspect: string; value: unknown } }).statement).toMatchObject({
        aspect: 'meta:tags',
        value: '',
    });
});

test('draws a setting a place has without presentation from its type', () => {
    const places = { ...SHIPPED_PLACES, ccSamplers: [...SHIPPED_PLACES['ccSamplers']!, 'kobold/gui_settings'] };
    const { host, sent } = mount(
        viewOf({
            places,
            values: { ...viewOf().values, 'kobold/gui_settings': true },
            api: { main: 'kobold', source: '', textgen: '', backend: 'kobold', mode: 'text' },
        }),
        () => <CcSamplers />,
    );
    const box = host.querySelector<HTMLInputElement>('#setting_kobold_gui_settings');
    expect(box?.checked).toBe(true);
    expect(box?.closest('label')?.textContent).toContain('Use the server’s own settings');
    box?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({
        type: 'settings.set',
        payload: { setting: 'kobold/gui_settings', level: 'user', value: false },
    });
});

test('names the statements that keep settings from settling on an order', () => {
    const cycles = [
        {
            settings: ['chat/temperature', 'chat/top_p'],
            statements: [
                { level: 'chat' as const, at: 0, statement: { set: true, aspect: 'order', value: ['device'] } },
                { level: 'preset:p1' as const, at: 2, statement: { set: true, aspect: 'order', value: ['chat'] } },
            ],
        },
    ];
    const { host } = mount(viewOf({ cycles }), () => <LevelSlider />);
    const shown = host.querySelector('.settings_cycle');
    expect(shown?.querySelector('.settings_cycle_settings')?.textContent).toBe('chat/temperature, chat/top_p');
    const items = [...(shown?.querySelectorAll('.settings_cycle_statement') ?? [])].map((li) => li.textContent);
    expect(items[0]).toContain('#1');
    expect(items[0]).toContain('["device"]');
    expect(items[1]).toContain('Warm');
    expect(items[1]).toContain('#3');
    expect(mount(viewOf(), () => <LevelSlider />).host.querySelector('.settings_cycle')).toBeNull();
});

test("draws a page tag's settings page in sections, under ids of its own, editing by setting", async () => {
    const openrouter = {
        main: 'openai',
        source: 'openrouter',
        textgen: '',
        backend: 'openrouter',
        mode: 'chat',
    } as const;
    const { host, sent } = mount(viewOf({ api: openrouter }), () => (
        <SettingsPage tag="connection" levels={<LevelSlider />} />
    ));
    expect(host.querySelector('.settings-page h3')?.textContent).toBe('Connection');
    expect(host.querySelector('.settings_level_range')).not.toBeNull();
    const ids = [...host.querySelectorAll('[data-field]')].map((block) => block.getAttribute('data-field') ?? '');
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id.startsWith('page_'))).toBe(true);
    expect(ids).toContain('page_connection_type');
    expect(host.querySelector('[data-section="service"] h4')?.textContent).toBe('Service options');

    const bypass = host.querySelector<HTMLInputElement>('#page_connection_bypass_status_check');
    if (!bypass) throw new Error('no bypass checkbox');
    bypass.checked = true;
    bypass.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.set',
        payload: { setting: 'connection/bypass_status_check', level: 'user', value: true },
    });
});

test('the Connection page shows the parts its type declares and sets them by setting', async () => {
    const compatible = {
        main: 'openai',
        source: 'custom',
        textgen: '',
        backend: 'openai_compatible',
        mode: 'chat',
    } as const;
    const values = { 'connection/type': 'openai_compatible', 'connection/mode': 'chat', 'connection/url': '' };
    const { host, sent } = mount(viewOf({ api: compatible, range: { from: 'default', to: 'tab' }, values }), () => (
        <SettingsPage tag="connection" levels={<LevelSlider />} />
    ));
    const shown = () => [...host.querySelectorAll('[data-field]')].map((block) => block.getAttribute('data-field'));
    expect(shown()).toEqual(
        expect.arrayContaining([
            'page_connection_type',
            'page_connection_mode',
            'page_connection_url',
            'page_connection_model',
        ]),
    );
    const edit = async (id: string, value: string) => {
        const area = host.querySelector<HTMLTextAreaElement>(`#${id}`);
        if (!area) throw new Error(id);
        area.value = value;
        area.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
    };
    await edit('page_connection_url', 'http://local/v1');
    typeInto(host, 'page_connection_model', 'qwen');
    expect(optionTexts()).toEqual(['Use “qwen”']);
    clickOption(0);
    await settle();
    expect(sent.slice(-2)).toEqual([
        { type: 'settings.set', payload: { setting: 'connection/url', level: 'tab', value: 'http://local/v1' } },
        { type: 'settings.set', payload: { setting: 'connection/model', level: 'tab', value: 'qwen' } },
    ]);

    const novel = mount(
        viewOf({ api: { main: 'novel', source: '', textgen: '', backend: 'novel', mode: 'text' }, values }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
    );
    const novelShown = [...novel.host.querySelectorAll('[data-field]')].map((block) =>
        block.getAttribute('data-field'),
    );
    expect(novelShown).toContain('page_connection_model');
    expect(novelShown).not.toContain('page_connection_mode');
    expect(novelShown).not.toContain('page_connection_url');
});

test('draws a response page field apart from the drawer field of the same setting', () => {
    const { host } = mount(viewOf(), () => <SettingsPage tag="response" levels={<LevelSlider />} />);
    expect(host.querySelector('#page_chat_temperature')).not.toBeNull();
    expect(host.querySelector('#temp_openai')).toBeNull();
});

const typeInto = (host: HTMLElement, id: string, text: string) => {
    const input = host.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) throw new Error(id);
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
};
const optionTexts = () =>
    [...document.querySelectorAll<HTMLElement>('.st-autocomplete-menu [role="option"]')].map(
        (option) => option.textContent,
    );
const clickOption = (at: number) => {
    document.querySelectorAll<HTMLElement>('.st-autocomplete-menu [role="option"]')[at]!.click();
    flushSync();
};
const compatibleChat = {
    main: 'openai',
    source: 'custom',
    textgen: '',
    backend: 'openai_compatible',
    mode: 'chat',
} as const;

test("a pick lists its source's options by label, narrows them as typed, and sets the chosen value", async () => {
    const live: LiveView = {
        picks: {
            'connection/model': {
                options: [
                    { value: 'qwen-7b', label: 'Qwen 7B' },
                    { value: 'llama-8b', label: 'Llama 8B' },
                ],
                edits: false,
                secret: false,
            },
        },
        status: null,
    };
    const values = { 'connection/type': 'openai_compatible', 'connection/model': 'llama-8b' };
    const { host, sent } = mount(
        viewOf({ api: compatibleChat, range: { from: 'default', to: 'user' }, values }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
        { ok: true },
        live,
    );
    expect(host.querySelector<HTMLInputElement>('#page_connection_model')?.value).toBe('Llama 8B');
    typeInto(host, 'page_connection_model', 'qwen');
    expect(optionTexts()).toEqual(['Qwen 7B', 'Use “qwen”']);
    clickOption(0);
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.set',
        payload: { setting: 'connection/model', level: 'user', value: 'qwen-7b' },
    });
});

test('a pick whose source edits saves typed text as a new entry, and renames and removes entries', async () => {
    const live: LiveView = {
        picks: {
            'connection/secret': { options: [{ value: 'id-1', label: 'Work key' }], edits: true, secret: true },
        },
        status: null,
    };
    const values = { 'connection/type': 'openai_compatible', 'connection/secret': 'id-1' };
    const { host, sent } = mount(
        viewOf({ api: compatibleChat, range: { from: 'default', to: 'user' }, values }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
        { ok: true },
        live,
    );
    const input = host.querySelector<HTMLInputElement>('#page_connection_secret')!;
    input.blur();
    flushSync();
    expect(input.value, 'the label, never the id').toBe('Work key');
    expect(input.type, 'a label is drawn as text').toBe('text');
    typeInto(host, 'page_connection_secret', 'sk-new');
    expect(input.type, 'a typed key is masked').toBe('password');
    expect(optionTexts(), 'the typed key is neither echoed nor matched, and comes first').toEqual([
        'Save what you typed as a new entry',
        'Work key',
    ]);
    clickOption(0);
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.pick.create',
        payload: { setting: 'connection/secret', level: 'user', value: 'sk-new' },
    });

    typeInto(host, 'page_connection_secret', '');
    document.querySelector<HTMLElement>('.st-autocomplete-menu .settings_pick_rename')!.click();
    flushSync();
    typeInto(host, 'page_connection_secret', 'Home key');
    expect(optionTexts()).toEqual(['Rename to “Home key”']);
    clickOption(0);
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.pick.rename',
        payload: { setting: 'connection/secret', value: 'id-1', label: 'Home key' },
    });

    typeInto(host, 'page_connection_secret', '');
    document.querySelector<HTMLElement>('.st-autocomplete-menu .settings_pick_remove')!.click();
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.pick.remove',
        payload: { setting: 'connection/secret', value: 'id-1' },
    });
});

test('the page whose tag the status check names shows the connection status as it updates', () => {
    const values = { 'connection/type': 'openai_compatible' };
    const { host, setLive } = mount(
        viewOf({ api: compatibleChat, values }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
        { ok: true },
        { picks: {}, status: { tag: 'connection', status: { state: 'checking' } } },
    );
    const status = () => host.querySelector('.settings_status');
    expect(status()?.getAttribute('data-state')).toBe('checking');
    setLive({
        picks: {},
        status: {
            tag: 'connection',
            status: { state: 'ok', model: 'qwen', notes: ['Through a proxy.'], balance: '$3.00 left', answer: null },
        },
    });
    flushSync();
    expect(status()?.querySelector('.settings_status_text')?.textContent).toBe('Connected: qwen');
    expect(status()?.querySelector('.settings_status_balance')?.textContent).toBe('$3.00 left');
    expect([...(status()?.querySelectorAll('.settings_status_note') ?? [])].map((note) => note.textContent)).toEqual([
        'Through a proxy.',
    ]);
    setLive({ picks: {}, status: { tag: 'connection', status: { state: 'failed', error: 'Unauthorized' } } });
    flushSync();
    expect(status()?.textContent).toBe('Not connected: Unauthorized');
    const response = mount(
        viewOf(),
        () => <SettingsPage tag="response" levels={<LevelSlider />} />,
        { ok: true },
        {
            picks: {},
            status: { tag: 'connection', status: { state: 'checking' } },
        },
    );
    expect(response.host.querySelector('.settings_status')).toBeNull();
});

test('a page shows as buttons the commands declaring its tag and the connected backend, and runs them', () => {
    const commands = testCommands();
    const ran: string[] = [];
    commands.commands.register([
        {
            id: 'test.any',
            label: 'Any backend',
            category: 'Connection',
            page: { tag: 'connection' },
            run: () => void ran.push('any'),
        },
        {
            id: 'test.router',
            label: 'OpenRouter only',
            category: 'Connection',
            page: { tag: 'connection', backends: ['openrouter'] },
            run: () => void ran.push('router'),
        },
        { id: 'test.response', label: 'Elsewhere', category: 'Chat', page: { tag: 'response' }, run: () => {} },
        { id: 'test.unplaced', label: 'Palette only', category: 'Chat', run: () => {} },
    ]);
    const { host, setCurrent } = mount(
        viewOf({ api: compatibleChat }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
        { ok: true },
        NO_LIVE,
        commands,
    );
    const buttons = () =>
        [...host.querySelectorAll<HTMLElement>('[data-command]')].map((button) => button.dataset['command']);
    expect(buttons()).toEqual(['test.any']);
    setCurrent(
        viewOf({ api: { main: 'openai', source: 'openrouter', textgen: '', backend: 'openrouter', mode: 'chat' } }),
    );
    flushSync();
    expect(buttons()).toEqual(['test.any', 'test.router']);
    host.querySelector<HTMLElement>('[data-command="test.router"]')!.click();
    expect(ran).toEqual(['router']);
});

test('a settings page asks for its options and status again when the window is focused or its tab reselected', () => {
    const [active, setActive] = createSignal(true);
    const { client, sent } = stand(viewOf());
    const host = document.createElement('div');
    document.body.append(host);
    render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'settings',
                        session: () => 's',
                        client,
                        active,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <SettingsPage tag="connection" levels={<LevelSlider />} />
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    flushSync();
    const rechecks = () => sent.filter((each) => each.type === 'settings.live.recheck').length;
    expect(rechecks()).toBe(0);
    window.dispatchEvent(new Event('focus'));
    expect(rechecks()).toBe(1);
    setActive(false);
    flushSync();
    window.dispatchEvent(new Event('focus'));
    expect(rechecks(), 'not while its tab is hidden').toBe(1);
    setActive(true);
    flushSync();
    expect(rechecks()).toBe(2);
});

test("a field shows its declaration's links for the connected backend", () => {
    const { host, setCurrent } = mount(
        viewOf({ api: compatibleChat }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
        { ok: true },
        NO_LIVE,
    );
    const links = () =>
        [...host.querySelectorAll<HTMLAnchorElement>('.settings_links a')].map((link) => link.getAttribute('href'));
    expect(links()).not.toContain('https://openrouter.ai/keys/');
    expect(links()).toContain('https://docs.sillytavern.app/usage/api-connections/openai/#prompt-post-processing');
    setCurrent(
        viewOf({ api: { main: 'openai', source: 'openrouter', textgen: '', backend: 'openrouter', mode: 'chat' } }),
    );
    flushSync();
    expect(links()).toContain('https://openrouter.ai/keys/');
    const link = host.querySelector<HTMLAnchorElement>('.settings_links a[href="https://openrouter.ai/keys/"]');
    expect([link?.target, link?.rel]).toEqual(['_blank', 'noopener noreferrer']);
});

test('a pick heads each run of options of one group with the group', () => {
    const live: LiveView = {
        picks: {
            'connection/model': {
                options: [
                    { value: 'a/big', label: 'Big', group: 'a' },
                    { value: 'b/large', label: 'Large', group: 'b' },
                    { value: 'b/small', label: 'Small', group: 'b' },
                ],
                edits: false,
                secret: false,
            },
        },
        status: null,
    };
    const { host } = mount(
        viewOf({
            api: compatibleChat,
            range: { from: 'default', to: 'user' },
            values: { 'connection/type': 'openai_compatible' },
        }),
        () => <SettingsPage tag="connection" levels={<LevelSlider />} />,
        { ok: true },
        live,
    );
    typeInto(host, 'page_connection_model', '');
    expect(
        [...document.querySelectorAll('.settings_pick_option')].map(
            (option) => option.querySelector('.settings_pick_group')?.textContent ?? null,
        ),
    ).toEqual(['a', 'b', null]);
});
