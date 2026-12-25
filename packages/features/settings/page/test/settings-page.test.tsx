import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import type { View } from '@st/kit';
import { byRole, nameOf, press, settle, theOne, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import { data } from '@st/protocol/test-data';
import { text } from '@st/protocol/text';
import { LIVE_VIEW, PLACES } from '../../protocol.ts';
import type { LiveView, PageTag, Predicate, SettingsView } from '../../protocol.ts';
import { SETTINGS } from '../../settings-index.js';
import { LevelSettings } from '../LevelSettings.tsx';
import { SettingsPage } from '../SettingsPage.tsx';
import { TokenPreviewProvider } from '../token-preview.ts';
import type { TokenPreview } from '../../tokens.ts';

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

const OPENAI = { main: 'openai', source: 'openai', textgen: '', backend: 'openai', mode: 'chat' } as const;
const COMPATIBLE = {
    main: 'openai',
    source: 'custom',
    textgen: '',
    backend: 'openai_compatible',
    mode: 'chat',
} as const;
const OPENROUTER = { main: 'openai', source: 'openrouter', textgen: '', backend: 'openrouter', mode: 'chat' } as const;

function viewOfSettings(over: Partial<SettingsView> = {}): SettingsView {
    return {
        places: SHIPPED_PLACES,
        touches: {},
        switches: {},
        cycles: [],
        statements: null,
        levels: [
            { level: 'default', name: null },
            { level: 'preset:p1', name: data('Warm'), on: true },
            { level: 'user', name: null },
            { level: 'device', name: data('Firefox on Linux') },
            { level: 'here', name: null },
            { level: 'tab', name: null },
        ],
        range: { from: 'default', to: 'user' },
        values: { 'chat/temperature': 1.2 },
        sources: { 'chat/temperature': 'user' },
        counts: {},
        ranges: {},
        api: OPENAI,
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

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

type Answer = { ok: true } | { ok: false; error: string };

function mount(
    tag: PageTag,
    view: SettingsView,
    options: {
        live?: LiveView;
        answer?: Answer;
        commands?: ReturnType<typeof testCommands>;
        // What is drawn instead of the page of `tag`.
        draw?: () => View;
        preview?: TokenPreview;
    } = {},
) {
    const [current, setCurrent] = createSignal(view);
    const [live, setLive] = createSignal<LiveView>(options.live ?? { picks: {}, status: null });
    const [active, setActive] = createSignal(true);
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return options.answer ?? { ok: true };
        },
        view: <T,>(name: string) => (name === LIVE_VIEW ? live : current) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const commands = options.commands ?? testCommands();
    // As packages/ui's kitOf: a registered command, for the kit's command buttons.
    const kit: Kit = {
        translate: () => undefined,
        locale: 'en',
        keys: () => undefined,
        command: (id) => {
            const command = commands.commands.all().find((each) => each.id === id);
            return command === undefined
                ? undefined
                : { label: text`${data(command.label)}`, run: () => void command.run(new Event('command')) };
        },
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <UiProvider value={{ client, ...commands, t: untranslated }}>
                    <TabProvider
                        value={{
                            id: 'settings',
                            session: () => 's',
                            client,
                            active,
                            openPage: async () => ({ error: 'no tabs' }),
                        }}
                    >
                        <TokenPreviewProvider value={options.preview ?? null}>
                            {toElement(options.draw?.() ?? viewOf(SettingsPage, { tag }))}
                        </TokenPreviewProvider>
                    </TabProvider>
                </UiProvider>
            </KitProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, setCurrent, setLive, setActive };
}

const settingsShown = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLElement>('[data-setting]')].map((field) => field.dataset['setting']);
const fieldOf = (host: HTMLElement, setting: string) => {
    const field = host.querySelector<HTMLElement>(`[data-setting="${setting}"]`);
    if (field === null) throw new Error(`no field for ${setting}`);
    return field;
};

test("draws a page tag's settings in a section per section tag, under the page's title and levels", () => {
    const { host } = mount('connection', viewOfSettings({ api: OPENROUTER }));
    expect(host.querySelector('h1')?.textContent).toBe('Connection');
    expect(byRole(host, 'slider').map((thumb) => thumb.getAttribute('aria-valuetext'))).toEqual(['Default', 'User']);
    expect(settingsShown(host)).toContain('connection/type');
    const service = [...host.querySelectorAll('[data-kit=section]')].find(
        (section) => section.querySelector('h2')?.textContent === 'Service options',
    );
    expect(service?.querySelector('[data-setting="connection/bypass_status_check"]')).not.toBeNull();
});

test('a control sends its edit at the top of the range, by setting', async () => {
    const { host, sent } = mount(
        'connection',
        viewOfSettings({ api: COMPATIBLE, range: { from: 'default', to: 'tab' } }),
    );
    const bypass = theOne(fieldOf(host, 'connection/bypass_status_check'), 'switch', 'Skip the status check');
    press(bypass, 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.set',
        payload: { setting: 'connection/bypass_status_check', level: 'tab', value: true },
    });
    const url = fieldOf(host, 'connection/url').querySelector('input')!;
    type(url, 'http://local/v1');
    press(url, 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.set',
        payload: { setting: 'connection/url', level: 'tab', value: 'http://local/v1' },
    });
});

test('a token setting’s control previews its value on its custom property until its write settles', async () => {
    const previews: [string, string | null][] = [];
    const { host, sent } = mount('appearance', viewOfSettings(), {
        preview: (property, value) => previews.push([property, value]),
    });
    const size = byRole(fieldOf(host, 'theme/thumbnail_size'), 'slider')[0]!;
    press(size, 'ArrowRight');
    await settle();
    expect(sent.at(-1)).toMatchObject({ type: 'settings.set', payload: { setting: 'theme/thumbnail_size' } });
    const value = (sent.at(-1)!.payload as { value: number }).value;
    expect(previews).toEqual([
        ['--st-thumbnail', `${value}px`],
        ['--st-thumbnail', null],
    ]);
});

test('shows the settings for the mode and backends they name', () => {
    const values = { 'connection/type': 'openai_compatible', 'connection/mode': 'chat', 'connection/url': '' };
    const compatible = mount('connection', viewOfSettings({ api: COMPATIBLE, values }));
    expect(settingsShown(compatible.host)).toEqual(
        expect.arrayContaining(['connection/type', 'connection/mode', 'connection/url', 'connection/model']),
    );
    const novel = mount(
        'connection',
        viewOfSettings({ api: { main: 'novel', source: '', textgen: '', backend: 'novel', mode: 'text' }, values }),
    );
    expect(settingsShown(novel.host)).toContain('connection/model');
    expect(settingsShown(novel.host)).not.toContain('connection/mode');
    expect(settingsShown(novel.host)).not.toContain('connection/url');
});

test('a refused edit is taken back and its reason shown at the field', async () => {
    const { host } = mount('connection', viewOfSettings({ api: COMPATIBLE }), {
        answer: { ok: false, error: 'No such server.' },
    });
    const url = fieldOf(host, 'connection/url').querySelector('input')!;
    type(url, 'http://nowhere');
    press(url, 'Enter');
    await vi.waitFor(() => expect(fieldOf(host, 'connection/url').textContent).toContain('Not saved: No such server.'));
    await vi.waitFor(() => expect(url.value).toBe(''));
});

test('a field names where its value comes from, and offers to restore the default', async () => {
    const { host, sent } = mount('response', viewOfSettings());
    const temperature = fieldOf(host, 'chat/temperature');
    expect(temperature.querySelector('[data-kit=badge]')?.textContent).toBe('User');
    press(theOne(temperature, 'button', 'Restore default'), 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.reset',
        payload: { setting: 'chat/temperature', level: 'user' },
    });
});

test('a pick lists its source’s options by label and sets the chosen value', async () => {
    const live: LiveView = {
        picks: {
            'connection/model': {
                options: [
                    { value: 'qwen-7b', label: data('Qwen 7B') },
                    { value: 'llama-8b', label: data('Llama 8B') },
                ],
                edits: false,
                secret: false,
            },
        },
        status: null,
    };
    const values = { 'connection/type': 'openai_compatible', 'connection/model': 'llama-8b' };
    const { host, sent } = mount('connection', viewOfSettings({ api: COMPATIBLE, values }), { live });
    const field = fieldOf(host, 'connection/model');
    const model = field.querySelector('[role=combobox]')!;
    expect(nameOf(model)).toBe('Model');
    type(model, 'Qwen');
    await vi.waitFor(() =>
        expect(byRole(field, 'option').map((option) => option.textContent)).toEqual(['Qwen 7B', 'Use “Qwen”']),
    );
    press(model, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'settings.set',
            payload: { setting: 'connection/model', level: 'user', value: 'qwen-7b' },
        }),
    );
});

test('a pick takes a typed value, but a secret pick searches its saved keys by label and takes a new key masked', async () => {
    const options = [{ value: 'qwen-7b', label: data('Qwen 7B') }];
    const live: LiveView = {
        picks: {
            'connection/model': { options, edits: false, secret: false },
            'connection/secret': { options: [{ value: 'k1', label: data('Work') }], edits: true, secret: true },
        },
        status: null,
    };
    const values = { 'connection/type': 'openai_compatible', 'connection/model': 'my-finetune' };
    const { host, sent } = mount('connection', viewOfSettings({ api: COMPATIBLE, values }), { live });
    const model = fieldOf(host, 'connection/model').querySelector<HTMLInputElement>('[role=combobox]')!;
    expect(model.value).toBe('my-finetune');
    type(model, 'mistral-large');
    await vi.waitFor(() =>
        expect(byRole(fieldOf(host, 'connection/model'), 'option').map((option) => option.textContent)).toEqual([
            'Use “mistral-large”',
        ]),
    );
    press(model, 'ArrowDown');
    press(model, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'settings.set',
            payload: { setting: 'connection/model', level: 'user', value: 'mistral-large' },
        }),
    );
    const secret = fieldOf(host, 'connection/secret');
    const saved = secret.querySelector('[role=combobox]')!;
    expect(nameOf(saved)).toBe('API key');
    type(saved, 'sk-abc');
    await settle();
    expect(byRole(secret, 'option')).toEqual([]);
    const key = secret.querySelector<HTMLInputElement>('input[type=password]')!;
    expect(nameOf(key)).toBe('New key');
    type(key, 'sk-abc');
    press(key, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'settings.pick.create',
            payload: { setting: 'connection/secret', level: 'user', value: 'sk-abc' },
        }),
    );
    await vi.waitFor(() => expect(key.value).toBe(''));
});

test('a typed value of a pick whose source edits is saved by the source', async () => {
    const live: LiveView = {
        picks: { 'connection/model': { options: [], edits: true, secret: false } },
        status: null,
    };
    const values = { 'connection/type': 'openai_compatible' };
    const { host, sent } = mount('connection', viewOfSettings({ api: COMPATIBLE, values }), { live });
    const model = fieldOf(host, 'connection/model').querySelector('[role=combobox]')!;
    type(model, 'mistral-large');
    await vi.waitFor(() => expect(byRole(fieldOf(host, 'connection/model'), 'option')).toHaveLength(1));
    press(model, 'ArrowDown');
    press(model, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'settings.pick.create',
            payload: { setting: 'connection/model', level: 'user', value: 'mistral-large' },
        }),
    );
});

test('draws colors and lists, and leaves out settings whose editor the root has none for', () => {
    const appearance = mount('appearance', viewOfSettings({ values: { 'theme/main_text_color': '#dcdcd2' } }));
    const color = fieldOf(appearance.host, 'theme/main_text_color');
    expect(color.querySelector('[data-kit=color-field]')).not.toBeNull();
    expect(color.querySelector('input')?.value).toBe('#dcdcd2');
    const chat = mount('chat', viewOfSettings({ values: { auto_swipe_blacklist: ['lorem', 'ipsum'] } }));
    const list = fieldOf(chat.host, 'auto_swipe_blacklist');
    expect([...list.querySelectorAll('[role=option]')].map((chip) => chip.textContent)).toEqual(
        expect.arrayContaining([expect.stringContaining('lorem'), expect.stringContaining('ipsum')]),
    );
    const prompts = mount('prompts', viewOfSettings());
    expect(settingsShown(prompts.host)).not.toContain('chat/prompts');
});

test('the page whose tag the status check names shows the connection status as it updates', () => {
    const { host, setLive } = mount('connection', viewOfSettings({ api: COMPATIBLE }), {
        live: { picks: {}, status: { tag: 'connection', status: { state: 'checking' } } },
    });
    const status = () => host.querySelector('[data-kit=status]');
    expect(status()?.textContent).toContain('Checking the connection…');
    setLive({
        picks: {},
        status: {
            tag: 'connection',
            status: {
                state: 'ok',
                model: data('qwen'),
                notes: [data('Through a proxy.')],
                balance: data('$3.00 left'),
                answer: null,
            },
        },
    });
    flush();
    expect(status()?.textContent).toContain('Connected: qwen');
    expect([...host.querySelectorAll('[data-kit=note]')].map((note) => note.textContent)).toEqual([
        '$3.00 left',
        'Through a proxy.',
    ]);
    setLive({ picks: {}, status: { tag: 'connection', status: { state: 'failed', error: data('Unauthorized') } } });
    flush();
    expect(status()?.getAttribute('role')).toBe('alert');
    expect(status()?.textContent).toContain('Not connected: Unauthorized');
    const response = mount('response', viewOfSettings(), {
        live: { picks: {}, status: { tag: 'connection', status: { state: 'checking' } } },
    });
    expect(response.host.querySelector('[data-kit=status]')).toBeNull();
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
    const { host, setCurrent } = mount('connection', viewOfSettings({ api: COMPATIBLE }), { commands });
    const buttons = () => [...host.querySelectorAll<HTMLElement>('[data-command]')].map((b) => b.dataset['command']);
    expect(buttons()).toEqual(['test.any']);
    setCurrent(viewOfSettings({ api: OPENROUTER }));
    flush();
    expect(buttons()).toEqual(['test.any', 'test.router']);
    press(theOne(host, 'button', 'OpenRouter only'), 'Enter');
    expect(ran).toEqual(['router']);
});

test('a settings page asks for its options and status again when the window is focused or its tab reselected', () => {
    const { sent, setActive } = mount('connection', viewOfSettings());
    const rechecks = () => sent.filter((each) => each.type === 'settings.live.recheck').length;
    expect(rechecks()).toBe(0);
    window.dispatchEvent(new Event('focus'));
    expect(rechecks()).toBe(1);
    setActive(false);
    flush();
    window.dispatchEvent(new Event('focus'));
    expect(rechecks(), 'not while its tab is hidden').toBe(1);
    setActive(true);
    flush();
    expect(rechecks()).toBe(2);
});

test("a field shows its declaration's links for the connected backend", () => {
    const { host, setCurrent } = mount('connection', viewOfSettings({ api: COMPATIBLE }));
    const links = () => byRole(host, 'link').map((link) => link.getAttribute('href'));
    expect(links()).not.toContain('https://openrouter.ai/keys/');
    expect(links()).toContain('https://docs.sillytavern.app/usage/api-connections/openai/#prompt-post-processing');
    setCurrent(viewOfSettings({ api: OPENROUTER }));
    flush();
    expect(links()).toContain('https://openrouter.ai/keys/');
    const link = host.querySelector<HTMLAnchorElement>('a[href="https://openrouter.ai/keys/"]');
    expect([link?.target, link?.rel]).toEqual(['_blank', 'noopener noreferrer']);
});

test('the level range sends the levels chosen', async () => {
    const { host, sent } = mount('response', viewOfSettings());
    const [, to] = byRole(host, 'slider');
    press(to!, 'ArrowRight');
    await vi.waitFor(() =>
        expect(sent.find((each) => each.type === 'settings.range')?.payload).toEqual({ from: 'default', to: 'device' }),
    );
});

test('LevelSettings draws what a level states, changed and removed there, and adds a setting at its resolved value', async () => {
    const values = { 'chat/temperature': 0.7, 'connection/url': 'http://preset/v1' };
    const { host, sent } = mount('response', viewOfSettings({ values: { 'chat/top_p': 0.9 } }), {
        draw: () => viewOf(LevelSettings, { level: 'preset:p1', values }),
    });
    // connection/url is shown though the backend has none: it is what the preset states.
    expect(settingsShown(host)).toEqual(['connection/url', 'chat/temperature']);
    const temperature = fieldOf(host, 'chat/temperature');
    expect(temperature.querySelector('[data-kit=badge]')).toBeNull();
    expect(theOne(temperature, 'spinbutton', 'Temperature').getAttribute('aria-valuenow')).toBe('0.7');
    press(theOne(temperature, 'button', 'Remove this setting'), 'Enter');
    await settle();
    expect(sent.at(-1)).toEqual({
        type: 'settings.unset',
        payload: { setting: 'chat/temperature', level: 'preset:p1' },
    });
    const add = theOne(host, 'combobox', 'Add a setting');
    type(add, 'Top P');
    await vi.waitFor(() => expect(byRole(document.body, 'option', 'Top P')).toHaveLength(1));
    press(add, 'Enter');
    await vi.waitFor(() =>
        expect(sent.at(-1)).toEqual({
            type: 'settings.set',
            payload: { setting: 'chat/top_p', level: 'preset:p1', value: 0.9 },
        }),
    );
});

test('a context template without a place for something says so, for text completion only', () => {
    const lacking = {
        'context/prompts': [{ identifier: 'char_description' }, { identifier: 'scenario' }],
        'context/prompt_order': [
            { identifier: 'char_description', enabled: true },
            { identifier: 'scenario', enabled: false },
        ],
    };
    const TEXT = {
        main: 'textgenerationwebui',
        source: '',
        textgen: 'llamacpp',
        backend: 'llamacpp',
        mode: '',
    } as const;
    const shown = (view: SettingsView) => mount('formatting', view).host.textContent;
    const said = shown(viewOfSettings({ api: TEXT, values: lacking }));
    expect(said).toContain('has no place for these');
    expect(said).toContain('Lorebook entries before the character');
    expect(said).toContain('Scenario');
    expect(shown(viewOfSettings({ api: TEXT }))).not.toContain('has no place for these');
    expect(shown(viewOfSettings({ values: lacking }))).not.toContain('has no place for these');
});
