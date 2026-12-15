import { flush as flushSync } from 'solid-js';
import { createRoot, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { FIELDS, PLACES } from '../protocol.ts';
import type { Predicate, SettingsView } from '../protocol.ts';
import { SETTINGS } from '../settings-data.js';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import { LevelSlider } from './LevelSlider.tsx';
import { CcOptions, CcSamplers, CcUtility } from './cc.tsx';
import { TgSamplers, TgTop } from './tg.tsx';
import { CommonLengths } from './common.tsx';
import type { Support } from './cc.tsx';
import { isVisible } from './fields.tsx';
import { settingsCompat } from './compat.ts';
import { WorldInfoSettings } from './world-info.tsx';

// The cascade's `covers` (src/settings-cascade.js), for the settings' shipped metadata.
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
            'oai_settings.temp_openai': 1.2,
            'oai_settings.names_behavior': 0,
            'oai_settings.show_thoughts': false,
            'oai_settings.function_calling': true,
            'oai_settings.assistant_prefill': '',
            'oai_settings.assistant_impersonation': '',
        },
        sources: { 'oai_settings.temp_openai': 'user' },
        counts: { user: 1, character: 3 },
        ranges: {},
        api: { main: 'openai', source: 'openai', textgen: '' },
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

function stand(view: SettingsView, settingChange: { ok: true } | { ok: false; error: string } = { ok: true }) {
    const [current, setCurrent] = createSignal<SettingsView>(view);
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return settingChange;
        },
        view: <T,>() => current as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    return { client, sent, setCurrent };
}

function mount(
    view: SettingsView,
    surface: () => JSX.Element,
    settingChange: { ok: true } | { ok: false; error: string } = { ok: true },
) {
    const stood = stand(view, settingChange);
    const host = document.createElement('div');
    host.id = 'openai_settings';
    document.body.append(host);
    createRoot(() =>
        render(
            () => (
                <UiProvider value={{ client: stood.client, ...testCommands(), t: (text) => text }}>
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
        ),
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

test('shows a field for the sources, backends and APIs it names', () => {
    const api = { main: 'openai', source: 'claude', textgen: 'llamacpp' };
    expect(isVisible(field('temp_openai'), api)).toBe(true);
    expect(isVisible(field('freq_pen_openai'), api)).toBe(false);
    expect(isVisible(field('dry_multiplier_textgenerationwebui'), api)).toBe(true);
    expect(isVisible(field('top_k_textgenerationwebui'), { ...api, textgen: 'generic' })).toBe(false);
    expect(isVisible(field('amount_gen'), api)).toBe(false);
});

test('renders each field under its old ids with its value', () => {
    const { host } = mount(viewOf(), () => <CcSamplers />);
    expect(host.querySelector<HTMLInputElement>('#temp_openai')?.value).toBe('1.2');
    expect(host.querySelector<HTMLInputElement>('#temp_counter_openai')?.value).toBe('1.2');
    expect(host.querySelector('#temp_openai')?.closest('[data-field]')?.getAttribute('data-field')).toBe('temp_openai');
    expect(host.querySelector('#freq_pen_openai')).not.toBeNull();
    expect(host.querySelector('#top_k_openai')).toBeNull();
});

test("marks the chat's level and dims what the range leaves unset", () => {
    const character = mount(
        viewOf({ range: { from: 'default', to: 'character' }, sources: { 'oai_settings.temp_openai': 'character' } }),
        () => <CcSamplers />,
    );
    const block = character.host.querySelector('[data-field="temp_openai"]');
    expect(block?.getAttribute('data-settings-level')).toBe('character');
    block?.querySelector<HTMLButtonElement>('.settings_unset')?.click();
    flushSync();
    expect(character.sent.at(-1)).toEqual({ type: 'settings.unset', payload: { path: 'oai_settings.temp_openai' } });

    const above = mount(viewOf({ range: { from: 'user', to: 'character' }, sources: {} }), () => <CcSamplers />);
    expect(above.host.querySelector('[data-field="temp_openai"]')?.getAttribute('data-settings-level')).toBe('unset');

    const chat = mount(
        viewOf({ range: { from: 'default', to: 'chat' }, sources: { 'oai_settings.temp_openai': 'chat' } }),
        () => <CcSamplers />,
    );
    chat.host.querySelector<HTMLButtonElement>('[data-field="temp_openai"] .settings_unset')?.click();
    flushSync();
    expect(chat.sent.at(-1)).toEqual({ type: 'settings.unset', payload: { path: 'oai_settings.temp_openai' } });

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
    expect(sent).toEqual([{ type: 'settings.set', payload: { path: 'oai_settings.temp_openai', value: 1.9 } }]);
    expect(temp.value).toBe('1.2');
    expect(host.querySelector('.settings_error')?.textContent).toBe('Temperature: at most 2');
});

test('renders a choice as radios under their old ids', () => {
    const { host, sent } = mount(viewOf(), () => <CcOptions support={support} />);
    expect(host.querySelector<HTMLInputElement>('#character_names_default')?.checked).toBe(true);
    expect(host.querySelector('#character_names_display')?.textContent).toBe('Default');
    host.querySelector<HTMLInputElement>('#character_names_completion')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.set', payload: { path: 'oai_settings.names_behavior', value: 1 } });
});

test('updates dependent fields from their source value', () => {
    const { host, setCurrent } = mount(viewOf({ api: { main: 'openai', source: 'claude', textgen: '' } }), () => (
        <CcOptions support={support} />
    ));
    expect(host.querySelector<HTMLSelectElement>('#tool_reasoning_mode')).toBeNull();
    expect(host.querySelector('#claude_function_prefill_warning')).toBeNull();
    setCurrent(
        viewOf({
            api: { main: 'openai', source: 'claude', textgen: '' },
            values: { ...viewOf().values, 'oai_settings.assistant_prefill': 'Sure,' },
        }),
    );
    flushSync();
    expect(host.querySelector('#claude_function_prefill_warning')).not.toBeNull();

    setCurrent(viewOf({ api: { main: 'openai', source: 'openrouter', textgen: '' } }));
    flushSync();
    expect(host.querySelector<HTMLSelectElement>('#tool_reasoning_mode')?.disabled).toBe(true);
    expect(host.querySelector('#openrouter_interleaved_thinking_disabled_hint')).not.toBeNull();
});

test('sets the default from the restore button', () => {
    const { host, sent } = mount(viewOf(), () => <CcUtility />);
    host.querySelector<HTMLElement>('#wi_format_restore')?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.reset', payload: { path: 'oai_settings.wi_format' } });
});

test('sends the range from the slider, which has a position for each level the tab has', () => {
    const { host, sent } = mount(viewOf(), () => <LevelSlider />);
    expect(
        [...host.querySelectorAll('.settings_level_label')].map((label) => label.getAttribute('data-level')),
    ).toEqual(['default', 'preset:p1', 'preset:p2', 'user', 'device', 'character', 'chat', 'tab']);
    expect(host.querySelector('[data-level="device"]')?.textContent).toBe('This device (Firefox on Linux)');
    expect(host.querySelector('[data-level="character"] .settings_level_count')?.textContent).toBe('3');
    const to = host.querySelector<HTMLInputElement>('.settings_level_to');
    if (!to) throw new Error('no slider');
    to.value = '5';
    to.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.range', payload: { from: 'default', to: 'character' } });
});

test('switches a preset from its position on the slider, showing whether the tab reads it', () => {
    const { host, sent } = mount(viewOf(), () => <LevelSlider />);
    const switches = [...host.querySelectorAll<HTMLInputElement>('.settings_level_switch')];
    expect(switches.map((input) => [input.closest('[data-level]')?.getAttribute('data-level'), input.checked])).toEqual(
        [
            ['preset:p1', true],
            ['preset:p2', false],
        ],
    );
    switches[1]!.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.switch', payload: { level: 'preset:p2', on: true } });
    expect(switches[1]!.checked).toBe(false);
});

test('rerenders the panel from a new view', () => {
    const { host, setCurrent } = mount(viewOf(), () => <CcSamplers />);
    setCurrent(viewOf({ values: { 'oai_settings.temp_openai': 0.4 } }));
    flushSync();
    expect(host.querySelector<HTMLInputElement>('#temp_openai')?.value).toBe('0.4');
});

test("maps upstream's settings object to the view and actions", async () => {
    const { client, sent, setCurrent } = stand(viewOf());
    const oai: Record<string, unknown> = { temp_openai: 0.9, custom_url: 'http://x' };
    createRoot(() => settingsCompat(client).bind(oai, 'oai_settings'));
    expect(oai['temp_openai']).toBe(1.2);
    oai['temp_openai'] = 1.2;
    expect(sent).toEqual([]);
    oai['temp_openai'] = 0.5;
    expect(sent).toEqual([{ type: 'settings.set', payload: { path: 'oai_settings.temp_openai', value: 0.5 } }]);
    expect(oai['temp_openai']).toBe(0.5);
    oai['custom_url'] = 'http://y';
    expect(oai['custom_url']).toBe('http://y');
    setCurrent(viewOf({ values: { 'oai_settings.temp_openai': 0.5 } }));
    flushSync();
    await Promise.resolve();
    expect(oai['temp_openai']).toBe(0.5);
    expect(JSON.parse(JSON.stringify(oai))).toMatchObject({ temp_openai: 0.5 });
});

test('reverts a rejected write once the server responds', async () => {
    const { client } = stand(viewOf(), { ok: false, error: 'no' });
    const oai: Record<string, unknown> = { temp_openai: 0.9 };
    createRoot(() => settingsCompat(client).bind(oai, 'oai_settings'));
    oai['temp_openai'] = 7;
    expect(oai['temp_openai']).toBe(7);
    await Promise.resolve();
    await Promise.resolve();
    expect(oai['temp_openai']).toBe(1.2);
});

test('runs a watch on later changes to its paths', () => {
    const { client, setCurrent } = stand(viewOf());
    let runs = 0;
    settingsCompat(client).watch(['oai_settings.openai_max_context'], () => runs++);
    flushSync();
    setCurrent(viewOf({ values: { 'oai_settings.temp_openai': 0.3 } }));
    flushSync();
    expect(runs).toBe(0);
    setCurrent(viewOf({ values: { 'oai_settings.openai_max_context': 9000 } }));
    flushSync();
    expect(runs).toBe(1);
});

const textgen = (over: Partial<SettingsView> = {}) =>
    viewOf({
        api: { main: 'textgenerationwebui', source: 'openai', textgen: 'llamacpp' },
        values: {
            'textgenerationwebui_settings.temp': 0.7,
            'textgenerationwebui_settings.top_a': 0,
            'textgenerationwebui_settings.min_p': 0,
            'textgenerationwebui_settings.json_schema': null,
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
            payload: { path: 'textgenerationwebui_settings.json_schema', value: { type: 'object' } },
        },
    ]);
});

test('shows the shared lengths for the text APIs', () => {
    const view = (main: string) =>
        viewOf({
            api: { main, source: 'openai', textgen: 'llamacpp' },
            values: { amount_gen: 300, max_context: 4096, 'power_user.max_context_unlocked': false },
        });
    const { host, setCurrent } = mount(view('kobold'), () => <CommonLengths />);
    expect(host.querySelector<HTMLInputElement>('#amount_gen_counter')?.value).toBe('300');
    expect(host.querySelector('#streaming_kobold')).not.toBeNull();
    expect(host.querySelector('#streaming_novel')).toBeNull();
    setCurrent(view('novel'));
    flushSync();
    expect(host.querySelector('#streaming_novel')).not.toBeNull();
    setCurrent(view('openai'));
    flushSync();
    expect(host.querySelector('#amount_gen')).toBeNull();
});

const worldInfo = (values: Record<string, unknown> = {}) =>
    viewOf({
        values: {
            'world_info_settings.world_info_depth': 2,
            'world_info_settings.world_info_budget': 25,
            'world_info_settings.world_info_min_activations': 0,
            'world_info_settings.world_info_max_recursion_steps': 3,
            'world_info_settings.world_info_character_strategy': 1,
            'world_info_settings.world_info_recursive': true,
            ...values,
        },
    });

test('renders every World Info field once with an edit each', async () => {
    const { host, sent, setCurrent } = mount(worldInfo(), () => <WorldInfoSettings />);
    const renderedFields = [...host.querySelectorAll('[data-field]')].map(
        (block) => block.getAttribute('data-field') ?? '',
    );
    expect(renderedFields.toSorted((one, other) => one.localeCompare(other))).toEqual(
        FIELDS.filter((f) => f.family === 'worldInfo')
            .map((f) => f.id)
            .toSorted((one, other) => one.localeCompare(other)),
    );
    const depth = host.querySelector<HTMLInputElement>('#wi_scan_depth');
    expect(depth?.value).toBe('2');
    expect(depth?.closest('label')?.textContent).toContain('Scan depth');
    expect(host.querySelector<HTMLButtonElement>('#wi_character_strategy')?.value).toBe('1');
    expect(host.querySelector<HTMLInputElement>('#wi_recursive')?.checked).toBe(true);

    const least = host.querySelector<HTMLInputElement>('#wi_min_activations');
    if (!least || !depth) throw new Error('no control');
    least.value = '4';
    least.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    const strategy = host.querySelector<HTMLButtonElement>('#wi_character_strategy');
    if (!strategy) throw new Error('no strategy');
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
        { type: 'settings.set', payload: { path: 'world_info_settings.world_info_min_activations', value: 4 } },
        { type: 'settings.set', payload: { path: 'world_info_settings.world_info_character_strategy', value: 2 } },
        { type: 'settings.set', payload: { path: 'world_info_settings.world_info_overflow_alert', value: true } },
    ]);

    setCurrent(
        worldInfo({
            'world_info_settings.world_info_min_activations': 4,
            'world_info_settings.world_info_max_recursion_steps': 0,
        }),
    );
    flushSync();
    expect(host.querySelector<HTMLInputElement>('#wi_max_recursion_steps')?.value).toBe('0');
});

test("reads a setting's value from the view for the old page", () => {
    const { client, setCurrent } = stand(worldInfo());
    const settings = settingsCompat(client);
    expect(settings.value('world_info_settings.world_info_overflow_alert')).toBeUndefined();
    setCurrent(worldInfo({ 'world_info_settings.world_info_overflow_alert': true }));
    flushSync();
    expect(settings.value('world_info_settings.world_info_overflow_alert')).toBe(true);
});

test("shows on a place's slider the tab's levels and only the presets stating about its settings", () => {
    const labels = (host: HTMLElement) =>
        [...host.querySelectorAll('.settings_level_label')].map((label) => label.getAttribute('data-level'));
    const touched = viewOf({ touches: { 'preset:p2': ['aiResponse'], 'preset:p1': ['backgrounds'] } });
    expect(labels(mount(touched, () => <LevelSlider place="aiResponse" />).host)).toEqual([
        'default',
        'preset:p2',
        'user',
        'device',
        'character',
        'chat',
        'tab',
    ]);
    const onEnd = viewOf({ touches: {}, range: { from: 'preset:p1', to: 'user' } });
    expect(labels(mount(onEnd, () => <LevelSlider place="aiResponse" />).host)).toContain('preset:p1');
    expect(labels(mount(viewOf(), () => <LevelSlider />).host)).toHaveLength(8);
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
    key.value = 'category';
    key.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    host.querySelector<HTMLElement>('.settings_meta')?.click();
    flushSync();
    expect((sent.at(-1)!.payload as { statement: { aspect: string; value: unknown } }).statement).toMatchObject({
        aspect: 'meta:category',
        value: '',
    });
});

test('draws a setting a place has without presentation from its type', () => {
    const places = { ...SHIPPED_PLACES, ccSamplers: [...SHIPPED_PLACES['ccSamplers']!, 'kobold/gui_settings'] };
    const { host, sent } = mount(
        viewOf({ places, values: { ...viewOf().values, 'kai_settings.gui_settings': true } }),
        () => <CcSamplers />,
    );
    const box = host.querySelector<HTMLInputElement>('#setting_kobold_gui_settings');
    expect(box?.checked).toBe(true);
    expect(box?.closest('label')?.textContent).toContain('kobold/gui_settings');
    box?.click();
    flushSync();
    expect(sent.at(-1)).toEqual({ type: 'settings.set', payload: { path: 'kai_settings.gui_settings', value: false } });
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
