import { data } from '@st/protocol/test-data';
import * as v from 'valibot';
import { LEVELS, LIMITS, actions, levelsIn, rangeWithin, samplerSelectOf, settingAtPath } from './protocol.ts';
import type {
    HeldSettings,
    LiveView,
    Level,
    LevelRange,
    PresentLevel,
    SettingsView,
    Statement,
    AppliedView,
} from './protocol.ts';
import { expect, test } from 'vite-plus/test';
import { settingsFeature } from './server.ts';
import type { LiveOptions, PickSource, Ports } from './server.ts';
import type { ActionContext, User } from '@st/server-ui';
import { NO_CONNECTION } from './model-limits.ts';
import { LAYOUT_PLACES } from './prompt-layout.ts';
import { PAGE_PATHS, SETTINGS } from './settings-index.js';
import type { LimitedConnection, ModelRecord } from './model-limits.ts';

const user: User = { handle: 'u', directories: { root: '/u' } };
const PLACES = Object.keys(LAYOUT_PLACES);

const held = (settings: Record<string, unknown>): HeldSettings => ({
    connection: { main_api: settings['main_api'] },
    templates: { instruct: {}, context: {}, sysprompt: {}, reasoning: {} },
    apis: { nai_settings: {}, kai_settings: {} },
    completions: { oai_settings: {}, textgenerationwebui_settings: {} },
    hashes: {},
});
const unswitchable: Pick<
    Ports,
    'createPreset' | 'switchPreset' | 'held' | 'places' | 'covered' | 'statements' | 'editStatements'
> = {
    createPreset: async () => ({ refused: 'No.' }),
    switchPreset: async () => 'No.',
    held,
    places: async () => ({ members: {}, touching: {}, cycles: [] }),
    covered: async () => [],
    statements: async () => [],
    editStatements: async () => 'No.',
};

// Levels hold setting names and page paths alike: a name is viewed at its first page path, a path as its setting.
const pathOf = (key: string) => PAGE_PATHS[key]?.[0] ?? key;
const nameOf = (key: string) => (SETTINGS[key] !== undefined ? key : settingAtPath(key));

function world(live: LiveOptions = {}) {
    type Shipped = (typeof LEVELS)[number];
    const levels: Record<Shipped, Record<string, unknown>> = {
        default: {
            main_api: 'openai',
            'oai_settings.chat_completion_source': 'openai',
            'chat/temperature': 1,
            max_context_unlocked: false,
        },
        ...(Object.fromEntries(LEVELS.filter((level) => level !== 'default').map((level) => [level, {}])) as Record<
            Exclude<Shipped, 'default'>,
            Record<string, unknown>
        >),
    };
    const models: Record<string, ModelRecord[]> = {};
    // Returned by the `view` port alongside the settings.
    const connection: LimitedConnection = { ...NO_CONNECTION };
    const writes: { character: string | null; range: LevelRange; key: string; value: unknown }[] = [];
    const batches: number[] = [];
    const switches: { range: LevelRange; key: string; on: boolean }[] = [];
    const nest = (flat: Record<string, unknown>) => {
        const out: Record<string, unknown> = {};
        for (const [path, value] of Object.entries(flat)) {
            const keys = path.split('.');
            let at = out;
            for (const key of keys.slice(0, -1)) at = (at[key] ??= {}) as Record<string, unknown>;
            at[keys.at(-1)!] = value;
        }
        return out;
    };
    const lists: Partial<Record<Level, Statement[]>> = {};
    const ports: Ports = {
        async view(_context, _character, range) {
            const inRange = levelsIn(range, LEVELS);
            const flat: Record<string, unknown> = {};
            const sources: Record<string, string> = {};
            const values: Record<string, unknown> = {};
            const valueSources: Record<string, string> = {};
            for (const level of inRange) {
                for (const [key, value] of Object.entries(levels[level as Shipped])) {
                    const name = nameOf(key);
                    flat[pathOf(key)] = value;
                    if (name !== undefined) values[name] = value;
                    if (level === 'default') continue;
                    sources[pathOf(key)] = level;
                    if (name !== undefined) valueSources[name] = level;
                }
            }
            return { settings: nest(flat), sources, values, valueSources, connection: { ...connection } };
        },
        async write(_context, character, range, entries) {
            batches.push(entries.length);
            for (const [key, value] of entries) {
                writes.push({ character, range, key, value });
                const at = levels[range.to as Shipped];
                if (value === undefined) delete at[key];
                else at[key] = value;
            }
            return null;
        },
        levels: async (context, character) => presentLevels(context.chat !== null, character),
        createPreset: async (_user, name) => ({ key: name }),
        switchPreset: async (_context, _character, range, key, on) => {
            if (key === 'gone') return 'The preset no longer exists.';
            switches.push({ range, key, on });
            return null;
        },
        held,
        // Supports only `{ key: 'name' }` predicates and `or`s of them; a place's predicate covers its members.
        places: async () => ({
            members: { ccSamplers: ['chat/temperature', 'chat/top_p'] },
            touching: { user: ['ccSamplers'] },
            cycles: [],
        }),
        covered: async (_context, _character, set) => {
            const names = (p: unknown): string[] => {
                const q = p as { key?: string; equals?: unknown; or?: unknown[] };
                if (q.key === 'name') return [String(q.equals)];
                return q.or?.flatMap(names) ?? [];
            };
            return names(set);
        },
        statements: async (_context, _character, level) => lists[level] ?? null,
        editStatements: async (_context, _character, level, change) => {
            const list = (lists[level] ??= []);
            if ('put' in change) {
                list.unshift(...change.put);
                return null;
            }
            const edit = change.list;
            const at = 'move' in edit ? edit.move.from : edit.remove.at;
            const saw = 'move' in edit ? edit.move.saw : edit.remove.saw;
            if (JSON.stringify(list[at]) !== JSON.stringify(saw))
                return 'Settings changed since they were shown. Reload and try again.';
            const [moved] = list.splice(at, 1);
            if ('move' in edit) list.splice(edit.move.to, 0, moved!);
            return null;
        },
        characterOf: async ({ chat }) => chat && CARA,
        models: (_user, source) => models[source] ?? [],
        defaults: () => ({
            'chat/temperature': 1,
            'chat/impersonation_prompt': '[Start]',
            'prompt/layout': PLACES.map((id) => ({ id })),
            'world_info/depth': 2,
            'world_info/min_activations': 0,
        }),
        ...viewStatePorts(),
    };
    const feature = settingsFeature(ports, live);
    const context = (session = 's1', chat: { tree: string } | null = { tree: 'cara' }): ActionContext => ({
        user,
        session,
        actsFor: session,
        device: null,
        chat,
        upload: null,
    });
    const view = (session?: string) => feature.views['settings']!(context(session)) as Promise<SettingsView>;
    const applied = () => feature.views['settings.applied']!(context()) as Promise<AppliedView>;
    const act = (type: string, payload: unknown, session?: string) => feature.actions[type]!(context(session), payload);
    const parts = async (session?: string) => {
        const seen: LiveView[] = [];
        for await (const part of feature.views['settings.live']!(context(session)) as AsyncIterable<LiveView>)
            seen.push(part);
        return seen;
    };
    return { levels, writes, batches, switches, models, lists, connection, view, applied, act, parts };
}

const CARA = '7';

// Tab levels, plus the chat and character levels when a chat is open. The tab reads preset p1.
function presentLevels(chat: boolean, character: string | null): PresentLevel[] {
    const ofCharacter: Level[] = character === null ? [] : ['character'];
    const levels: Level[] = [
        'default',
        'preset:p1',
        'user',
        ...ofCharacter,
        ...(chat ? (['here'] as const) : []),
        'tab',
    ];
    return levels.map((level) => (level === 'preset:p1' ? { level, name: null, on: true } : { level, name: null }));
}

function viewStatePorts(): Pick<Ports, 'viewState' | 'setViewState'> {
    const states = new Map<string, unknown>();
    return {
        viewState: async ({ session }, name) => states.get(`${session} ${name}`),
        setViewState: async ({ session }, name, value) => {
            states.set(`${session} ${name}`, value);
        },
    };
}

test("resolves each field's value, level and deciding API", async () => {
    const w = world();
    Object.assign(w.connection, { api: 'openai', source: 'openai', backend: 'openai', mode: 'chat' });
    w.levels.user['chat/temperature'] = 1.4;
    const view = await w.view();
    expect(view.values['chat/temperature']).toBe(1.4);
    expect(view.sources['chat/temperature']).toBe('user');
    expect(view.range).toEqual({ from: 'default', to: 'user' });
    expect(view.levels.map(({ level }) => level)).toEqual(['default', 'preset:p1', 'user', 'character', 'here', 'tab']);
    expect(view.api).toEqual({ main: 'openai', source: 'openai', textgen: '', backend: 'openai', mode: 'chat' });
});

test('says what the prompt layout in use leaves out', async () => {
    const w = world();
    expect((await w.view()).withoutPlace).toEqual([]);
    w.levels.tab['prompt/layout'] = [
        { id: 'char_description' },
        { id: 'group', name: 'Group', enabled: false },
        { id: 'scenario', parent: 'group' },
        ...PLACES.filter((id) => id !== 'char_description' && id !== 'scenario').map((id) => ({ id })),
    ];
    expect((await w.view()).withoutPlace).toEqual(['scenario']);
});

test('counts levels over the whole chat', async () => {
    const w = world();
    w.levels.character['chat/temperature'] = 0.3;
    const view = await w.view();
    expect(view.values['chat/temperature']).toBe(1);
    expect(view.counts.character).toBe(1);
});

test("writes a set to the range's top level for the tab's chat", async () => {
    const w = world();
    expect(await w.act('settings.range', { from: 'default', to: 'character' })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    await w.act('settings.set', { setting: 'chat/temperature', level: 'character', value: 0.7 });
    expect(w.writes.at(-1)).toEqual({
        character: CARA,
        range: { from: 'default', to: 'character' },
        key: 'chat/temperature',
        value: 0.7,
    });
    expect((await w.view('s2')).range).toEqual({ from: 'default', to: 'user' });
    expect((await w.view('s1')).sources['chat/temperature']).toBe('character');
});

test('writes a setting at the level given, falling back within the range, and the view reads it by name', async () => {
    const w = world();
    await w.act('settings.range', { from: 'default', to: 'tab' });
    expect(await w.act('settings.set', { setting: 'chat/temperature', level: 'character', value: 0.4 })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.writes.at(-1)).toEqual({
        character: CARA,
        range: { from: 'default', to: 'character' },
        key: 'chat/temperature',
        value: 0.4,
    });
    const view = await w.view();
    expect(view.values['chat/temperature']).toBe(0.4);
    expect(view.sources['chat/temperature']).toBe('character');
    await w.act('settings.range', { from: 'here', to: 'tab' });
    await w.act('settings.set', { setting: 'chat/temperature', level: 'user', value: 0.5 });
    expect(w.writes.at(-1)).toMatchObject({ range: { from: 'user', to: 'user' } });
    expect(await w.act('settings.set', { setting: 'chat/temperature', level: 'device', value: 0.6 })).toEqual({
        rejected: 'This tab has no “This device” level.',
    });
});

test('rejects an invalid value without writing', async () => {
    const w = world();
    expect(await w.act('settings.set', { setting: 'chat/temperature', level: 'user', value: 'hot' })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('settings.set', { setting: 'chat/temperature', level: 'user', value: 99 })).toMatchObject({
        rejected: expect.stringMatching(/at most/),
    });
    expect(await w.act('settings.set', { setting: 'chat/names_behavior', level: 'user', value: 7 })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('settings.set', { setting: 'nowhere.at_all', level: 'user', value: 1 })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(w.writes).toEqual([]);
});

test('rejects a context size past the locked limit until unlocked', async () => {
    const w = world();
    const big = LIMITS.context.locked.max + 64;
    expect(await w.act('settings.set', { setting: 'max_context', level: 'user', value: big })).toMatchObject({
        rejected: expect.any(String),
    });
    w.levels.user['max_context_unlocked'] = true;
    expect(await w.act('settings.set', { setting: 'max_context', level: 'user', value: big })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect((await w.view()).ranges['max_context']).toEqual(LIMITS.context.unlocked);
});

test('removes a value at the top level but not from the defaults', async () => {
    const w = world();
    w.levels.user['chat/temperature'] = 1.4;
    await w.act('settings.unset', { setting: 'chat/temperature', level: 'user' });
    expect((await w.view()).values['chat/temperature']).toBe(1);
    await w.act('settings.range', { from: 'default', to: 'default' });
    expect(await w.act('settings.unset', { setting: 'chat/temperature', level: 'default' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('orders a range from farther to closer', async () => {
    const w = world();
    expect(await w.act('settings.range', { from: 'character', to: 'user' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test("derives ranges from the connection's chat completion source and model", async () => {
    const w = world();
    Object.assign(w.connection, { source: 'claude', model: 'claude-3-haiku' });
    let view = await w.view();
    expect(view.ranges['chat/openai_max_context']?.max).toBe(200_000);
    expect(view.ranges['chat/temperature']?.max).toBe(1);
    expect(await w.act('settings.set', { setting: 'chat/temperature', level: 'user', value: 1.5 })).toMatchObject({
        rejected: expect.stringMatching(/at most 1/),
    });
    w.connection.source = 'cohere';
    expect((await w.view()).ranges['chat/presence_penalty']).toMatchObject({ min: 0, max: 1 });
    Object.assign(w.connection, { source: 'openrouter', model: 'x/y' });
    w.models['openrouter'] = [{ id: 'x/y', context_length: 32_000 }];
    view = await w.view();
    expect(view.ranges['chat/openai_max_context']?.max).toBe(32_000);
    expect(
        await w.act('settings.set', { setting: 'chat/openai_max_context', level: 'user', value: 40_000 }),
    ).toMatchObject({
        rejected: expect.any(String),
    });
});

test('rejects a value beyond a named range', async () => {
    const w = world();
    expect(
        await w.act('settings.set', { setting: 'chat/tool_call_recurse_limit', level: 'user', value: 500 }),
    ).toMatchObject({
        rejected: expect.any(String),
    });
});

test("resets to the app default at the range's top", async () => {
    const w = world();
    w.levels.user['chat/impersonation_prompt'] = 'mine [Start]';
    expect(await w.act('settings.reset', { setting: 'chat/impersonation_prompt', level: 'user' })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.writes.at(-1)).toMatchObject({ key: 'chat/impersonation_prompt', value: '[Start]' });
});

test('falls back to the app default when no level sets a field', async () => {
    const w = world();
    const view = await w.view();
    expect(view.values['chat/impersonation_prompt']).toBe('[Start]');
    expect(view.sources['chat/impersonation_prompt']).toBeUndefined();
});

test('follows the text backend for top K off and mirostat modes', async () => {
    const w = world();
    w.connection.textType = 'aphrodite';
    let view = await w.view();
    expect(view.ranges['text/top_k']).toMatchObject({ min: -1 });
    expect(view.ranges['text/mirostat_mode']).toMatchObject({ step: 2 });
    expect(await w.act('settings.set', { setting: 'text/mirostat_mode', level: 'user', value: 1 })).toMatchObject({
        rejected: expect.any(String),
    });
    w.connection.textType = 'llamacpp';
    view = await w.view();
    expect(view.ranges['text/top_k']).toMatchObject({ min: 0 });
});

test('writes every sampler at once on neutralize', async () => {
    const w = world();
    w.connection.textType = 'vllm';
    expect(await w.act('settings.neutralize', {})).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.batches).toEqual([expect.any(Number)]);
    expect(w.batches[0]).toBeGreaterThan(40);
    expect(w.levels.user['text/top_k']).toBe(-1);
    expect(w.levels.user['text/temp']).toBe(1);
});

test("names the API in use as the connection settings resolve it, not by the page's paths", async () => {
    const w = world();
    w.levels.user['main_api'] = 'openai';
    w.levels.user['textgenerationwebui_settings.type'] = 'ooba';
    Object.assign(w.connection, {
        api: 'textgenerationwebui',
        textType: 'koboldcpp',
        backend: 'koboldcpp',
        mode: 'text',
    });
    expect((await w.view()).api).toEqual({
        main: 'textgenerationwebui',
        source: '',
        textgen: 'koboldcpp',
        backend: 'koboldcpp',
        mode: 'text',
    });
    Object.assign(w.connection, { api: 'openai', source: 'claude', textType: '', backend: 'claude', mode: 'chat' });
    expect((await w.view()).api).toEqual({
        main: 'openai',
        source: 'claude',
        textgen: '',
        backend: 'claude',
        mode: 'chat',
    });
    expect(await w.act('settings.neutralize', {}), 'no text completion backend to neutralize for').toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('settings.samplers', { manual: true })).toMatchObject({ rejected: expect.any(String) });
});

test('keeps the sampler select per user and backend', async () => {
    const w = world();
    w.connection.textType = 'ooba';
    expect(samplerSelectOf(await w.view())).toEqual({ manual: false, visible: [] });
    await w.act('settings.samplers', { manual: true, visible: ['temp', 'top_p'] });
    expect(samplerSelectOf(await w.view())).toEqual({ manual: true, visible: ['temp', 'top_p'] });
    w.connection.textType = 'tabby';
    expect(samplerSelectOf(await w.view())).toEqual({ manual: false, visible: [] });
    await w.act('settings.samplers.import', {
        ooba: { manual: false, visible: ['min_p'] },
        tabby: { manual: true, visible: ['min_p', 'no_such_sampler'] },
    });
    expect(samplerSelectOf(await w.view())).toEqual({ manual: true, visible: ['min_p'] });
    w.connection.textType = 'ooba';
    expect(samplerSelectOf(await w.view())).toEqual({ manual: true, visible: ['temp', 'top_p'] });
    await w.act('settings.samplers.reset', {});
    expect(samplerSelectOf(await w.view())).toEqual({ manual: false, visible: [] });
});

test("keeps the sampler select at the range's top level, and imports the page's at the user's", async () => {
    const w = world();
    w.connection.textType = 'ooba';
    await w.act('settings.range', { from: 'default', to: 'character' });
    await w.act('settings.samplers', { manual: true, visible: ['temp'] });
    expect(w.writes.at(-1)).toMatchObject({ character: CARA, range: { to: 'character' } });
    expect(samplerSelectOf(await w.view())).toEqual({ manual: true, visible: ['temp'] });
    await w.act('settings.samplers.import', { tabby: { manual: true, visible: ['min_p'] } });
    expect(w.writes.at(-1)).toMatchObject({ character: null, range: { to: 'user' } });
    await w.act('settings.range', { from: 'default', to: 'user' });
    expect(samplerSelectOf(await w.view())).toEqual({ manual: false, visible: [] });
});

test('answers a write that has no place at the top level with why', async () => {
    const refusing = settingsFeature({
        view: async () => ({ settings: {}, sources: {}, values: {}, valueSources: {} }),
        write: async () => 'No place.',
        levels: async () => presentLevels(false, null),
        ...unswitchable,
        characterOf: async () => null,
        models: () => [],
        defaults: () => ({}),
        ...viewStatePorts(),
    });
    const context: ActionContext = { user, session: 's1', actsFor: 's1', device: null, chat: null, upload: null };
    for (const [type, payload] of [
        ['settings.set', { setting: 'chat/temperature', level: 'user', value: 0.5 }],
        ['settings.unset', { setting: 'chat/temperature', level: 'user' }],
        ['settings.reset', { setting: 'chat/temperature', level: 'user' }],
        ['settings.samplers', { manual: true, backend: 'ooba' }],
    ] as const) {
        expect(await refusing.actions[type]!(context, payload)).toEqual({ rejected: 'No place.' });
    }
});

test('fits the context to a model in one write', async () => {
    const w = world();
    expect(await w.act('settings.fitContext', { size: 4096 })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.levels.user['max_context']).toBe(4096);
    expect(w.levels.user['max_context_unlocked']).toBeUndefined();
    await w.act('settings.fitContext', { size: 32768 });
    expect(w.batches.at(-1)).toBe(2);
    expect(w.levels.user['max_context_unlocked']).toBe(true);
    expect(await w.act('settings.fitContext', { size: 10_000_000 })).toMatchObject({ rejected: expect.any(String) });
});

const DEPTH = 'world_info/depth';
const LEAST = 'world_info/min_activations';
const ROUNDS = 'world_info/max_recursion_steps';

test('requires a World Info count to be a whole number in range', async () => {
    const w = world();
    for (const [setting, value] of [
        [DEPTH, 1001],
        [DEPTH, -1],
        [DEPTH, 2.5],
        ['world_info/budget', 0],
        ['world_info/budget', 101],
        [ROUNDS, 11],
        ['world_info/character_strategy', 3],
        ['world_info/recursive', 1],
    ] as const)
        expect(await w.act('settings.set', { setting, level: 'user', value }), `${setting} ${value}`).toMatchObject({
            rejected: expect.any(String),
        });
    expect(w.writes).toEqual([]);
    await w.act('settings.set', { setting: DEPTH, level: 'user', value: 1000 });
    expect(w.writes.at(-1)).toMatchObject({ key: DEPTH, value: 1000 });
});

test('keeps look-back and entry rounds mutually exclusive', async () => {
    const w = world();
    w.levels.user[ROUNDS] = 3;
    await w.act('settings.set', { setting: LEAST, level: 'user', value: 4 });
    expect(w.batches).toEqual([2]);
    expect((await w.view()).values).toMatchObject({ [LEAST]: 4, [ROUNDS]: 0 });
    await w.act('settings.set', { setting: ROUNDS, level: 'user', value: 2 });
    expect((await w.view()).values).toMatchObject({ [LEAST]: 0, [ROUNDS]: 2 });
    await w.act('settings.set', { setting: ROUNDS, level: 'user', value: 0 });
    await w.act('settings.set', { setting: LEAST, level: 'user', value: 0 });
    expect(w.batches).toEqual([2, 2, 1, 1]);
});

test("resends dependent views when a tab's range changes", async () => {
    const feature = settingsFeature(
        {
            view: async () => ({ settings: {}, sources: {}, values: {}, valueSources: {} }),
            write: async () => null,
            levels: async () => presentLevels(false, null),
            ...unswitchable,
            characterOf: async () => null,
            models: () => [],
            defaults: () => ({}),
            ...viewStatePorts(),
        },
        { followRange: ['presets'] },
    );
    const context: ActionContext = { user, session: 's1', actsFor: 's1', device: null, chat: null, upload: null };
    expect(await feature.tabRange(context)).toEqual({ from: 'default', to: 'user' });
    expect(await feature.actions['settings.range']!(context, { from: 'default', to: 'tab' })).toEqual({
        changed: ['settings', 'settings.live', 'presets'],
    });
    expect(await feature.tabRange(context)).toEqual({ from: 'default', to: 'tab' });
    expect(await feature.tabRange({ ...context, session: 's2' })).toEqual({ from: 'default', to: 'user' });
});

test('writes into a preset at its level, resending the views that follow the range', async () => {
    const written: LevelRange[] = [];
    const feature = settingsFeature(
        {
            view: async () => ({ settings: {}, sources: {}, values: {}, valueSources: {} }),
            write: async (_context, _character, range) => {
                written.push(range);
                return null;
            },
            levels: async () => presentLevels(false, null),
            ...unswitchable,
            characterOf: async () => null,
            models: () => [],
            defaults: () => ({ 'chat/temperature': 1 }),
            ...viewStatePorts(),
        },
        { followRange: ['presets'] },
    );
    const context: ActionContext = { user, session: 's1', actsFor: 's1', device: null, chat: null, upload: null };
    const changed = { changed: ['settings', 'settings.live', 'presets'] };
    const at = { setting: 'chat/temperature', level: 'preset:p1' } as const;
    expect(await feature.actions['settings.set']!(context, { ...at, value: 0.5 })).toEqual(changed);
    expect(await feature.actions['settings.unset']!(context, at)).toEqual(changed);
    expect(await feature.actions['settings.reset']!(context, at)).toEqual(changed);
    expect(written.map((range) => range.to)).toEqual(['preset:p1', 'preset:p1', 'preset:p1']);
    expect(await feature.actions['settings.set']!(context, { ...at, level: 'user', value: 0.5 })).toEqual({
        changed: ['settings', 'settings.live'],
    });
});

test('offers only the levels the tab has, and reads a range within them', async () => {
    const w = world();
    expect(await w.act('settings.range', { from: 'default', to: 'device' })).toMatchObject({
        rejected: 'This tab has no “This device” level.',
    });
    expect(await w.act('settings.range', { from: 'user', to: 'here' })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    w.levels.here['chat/temperature'] = 0.2;
    const view = await w.view();
    expect(view.range).toEqual({ from: 'user', to: 'here' });
    expect(view.values['chat/temperature']).toBe(0.2);
    expect(view.sources['chat/temperature']).toBe('here');
    expect(view.counts.here).toBe(1);
    await w.act('settings.unset', { setting: 'chat/temperature', level: 'here' });
    expect(w.writes.at(-1)).toMatchObject({ range: { from: 'user', to: 'here' }, value: undefined });
});

test("moves a range's ends inward onto the levels a tab has", () => {
    const solo: Level[] = ['default', 'preset:p1', 'user', 'character', 'here', 'tab'];
    expect(rangeWithin({ from: 'default', to: 'device' }, solo)).toEqual({ from: 'default', to: 'user' });
    expect(rangeWithin({ from: 'device', to: 'tab' }, solo)).toEqual({ from: 'character', to: 'tab' });
    expect(rangeWithin({ from: 'bookmarks', to: 'bookmarks' }, solo)).toEqual({ from: 'character', to: 'character' });
});

test('places each preset level below the level that has it above, and leaves a gone preset for the default end', () => {
    const levels: Level[] = ['default', 'preset:a', 'user', 'preset:b', 'character', 'tab'];
    expect(rangeWithin({ from: 'preset:b', to: 'tab' }, levels)).toEqual({ from: 'preset:b', to: 'tab' });
    expect(rangeWithin({ from: 'device', to: 'character' }, levels)).toEqual({ from: 'character', to: 'character' });
    expect(rangeWithin({ from: 'preset:gone', to: 'preset:gone' }, levels)).toEqual({ from: 'default', to: 'user' });
    expect(rangeWithin({ from: 'default', to: 'preset:a' }, levels)).toEqual({ from: 'default', to: 'preset:a' });
});

test("switches a preset at the range's top level, resending the views that follow the range", async () => {
    const w = world();
    await w.act('settings.range', { from: 'default', to: 'character' });
    expect(await w.act('settings.switch', { level: 'preset:p1', on: true })).toEqual({
        changed: ['settings', 'settings.live', 'settings.applied'],
    });
    expect(w.switches).toEqual([{ range: { from: 'default', to: 'character' }, key: 'p1', on: true }]);
    expect(await w.act('settings.switch', { level: 'preset:gone', on: true })).toEqual({
        rejected: 'The preset no longer exists.',
    });
    await w.act('settings.range', { from: 'default', to: 'default' });
    expect(await w.act('settings.switch', { level: 'preset:p1', on: false })).toEqual({
        rejected: 'Defaults can’t be changed.',
    });
    expect(w.switches).toHaveLength(1);
    expect((await w.view()).held.connection).toEqual({ main_api: 'openai' });
});

test("states for a set at the range's top level, refusing a value one of its settings can't take", async () => {
    const w = world();
    await w.act('settings.range', { from: 'default', to: 'user' });
    const set = {
        or: [
            { key: 'name', equals: 'chat/temperature' },
            { key: 'name', equals: 'chat/top_p' },
        ],
    };
    expect(
        await w.act('settings.statements.add', { statement: { set, aspect: 'value', value: 'warm' } }),
    ).toMatchObject({ rejected: expect.any(String) });
    expect(await w.act('settings.statements.add', { statement: { set, aspect: 'value', value: 0.9 } })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(
        await w.act('settings.statements.add', { statement: { set, aspect: 'on:preset:p1', value: 'yes' } }),
    ).toMatchObject({ rejected: expect.any(String) });
    expect(
        await w.act('settings.statements.add', { statement: { set, aspect: 'meta:name', value: 'x' } }),
    ).toMatchObject({ rejected: expect.any(String) });
    expect(await w.act('settings.statements.add', { statement: { set, aspect: 'meta:tags', value: ['x'] } })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    const view = await w.view();
    expect(view.statements?.map((s) => s.aspect)).toEqual(['meta:tags', 'value']);
    expect(view.places).toEqual({ ccSamplers: ['chat/temperature', 'chat/top_p'] });
    expect(view.touches).toEqual({ user: ['ccSamplers'] });
});

test('moves and removes a statement only on the list as it was shown', async () => {
    const w = world();
    await w.act('settings.range', { from: 'default', to: 'user' });
    const first: Statement = { set: { key: 'name', equals: 'chat/top_p' }, aspect: 'value', value: 0.5 };
    const second: Statement = { set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 1 };
    w.lists.user = [first, second];
    expect(await w.act('settings.statements.move', { from: 0, to: 1, saw: second })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('settings.statements.move', { from: 0, to: 1, saw: first })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.lists.user).toEqual([second, first]);
    expect(await w.act('settings.statements.remove', { at: 1, saw: first })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.lists.user).toEqual([second]);
    await w.act('settings.range', { from: 'default', to: 'default' });
    expect(await w.act('settings.statements.remove', { at: 0, saw: second })).toEqual({
        rejected: 'Defaults can’t be changed.',
    });
    expect((await w.view()).statements).toBeNull();
});

test('names the narrowest level switching each preset on, and applies presets there from a range ending on one', async () => {
    const w = world();
    const on = (value: boolean) => ({ set: true, aspect: 'on:preset:p1', value });
    expect((await w.view()).switches).toEqual({});
    w.lists['user'] = [on(true)];
    w.lists['character'] = [on(false)];
    expect((await w.view()).switches).toEqual({ 'preset:p1': 'user' });
    w.lists['here'] = [on(true)];
    expect((await w.view()).switches).toEqual({ 'preset:p1': 'here' });
    await w.act('settings.range', { from: 'default', to: 'preset:p1' });
    expect((await w.view()).range).toEqual({ from: 'default', to: 'preset:p1' });
    await w.act('settings.switch', { level: 'preset:p1', on: true });
    expect(w.switches).toEqual([{ range: { from: 'default', to: 'here' }, key: 'p1', on: true }]);
});

test("edits a preset's statements when named, not the range's top level", async () => {
    const w = world();
    const statement = { set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 0.5 };
    expect(await w.act('settings.statements.add', { statement, level: 'preset:p1' })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.lists['preset:p1']).toEqual([statement]);
    expect(w.lists['user']).toBeUndefined();
    await w.act('settings.statements.remove', { at: 0, saw: statement, level: 'preset:p1' });
    expect(w.lists['preset:p1']).toEqual([]);
    expect(v.safeParse(actions['settings.statements.add'], { statement, level: 'user' }).success).toBe(false);
});

const OK_M = { state: 'ok', model: data('m'), notes: [], balance: null, answer: null } as const;

// A source listing `options`, keyed on `connection/url`; counts its fetches. Saves, renames and removes in `options`.
function fakeSource(options: { value: string; label: string }[]) {
    const fetches: string[] = [];
    const source: PickSource = {
        key: ({ values }) => String(values['connection/url'] ?? ''),
        options: async ({ values }) => {
            fetches.push(String(values['connection/url'] ?? ''));
            return options.map((option) => ({ ...option, label: data(option.label) }));
        },
        create: async (_at, value) => {
            if (value === 'bad') return { rejected: 'Not a key.' };
            options.push({ value: `id-${value}`, label: `Key ${value}` });
            return { value: `id-${value}` };
        },
        rename: async (_at, value, label) => {
            const found = options.find((option) => option.value === value);
            if (!found) return 'No such key.';
            found.label = label;
            return null;
        },
        remove: async (_at, value) => {
            options.splice(
                options.findIndex((option) => option.value === value),
                1,
            );
            return null;
        },
    };
    return { source, fetches };
}

const COMPATIBLE = { api: 'openai', source: 'custom', backend: 'openai_compatible', mode: 'chat' } as const;

test("a pick's options come from its source in the registry, fetched once per key after the settings settle", async () => {
    const { source, fetches } = fakeSource([{ value: 'm1', label: 'Model one' }]);
    const w = world({ sources: { models: source }, settleMs: 1 });
    Object.assign(w.connection, COMPATIBLE);
    w.levels.user['connection/url'] = 'http://a';
    const first = await w.parts();
    expect(first[0]!.picks['connection/model']).toEqual({ options: null, edits: true, secret: false });
    expect(first.at(-1)!.picks['connection/model']).toEqual({
        options: [{ value: 'm1', label: 'Model one' }],
        edits: true,
        secret: false,
    });
    expect(first.at(-1)!.picks['connection/secret'], 'no secrets source in this registry').toBeUndefined();
    expect(await w.parts()).toHaveLength(1);
    w.levels.user['connection/url'] = 'http://b';
    await w.parts();
    expect(fetches).toEqual(['http://a', 'http://b']);
    Object.assign(w.connection, { ...COMPATIBLE, backend: 'claude' });
    expect((await w.parts())[0]!.picks['connection/model'], 'a pick its backend doesn’t show').toBeDefined();
    Object.assign(w.connection, { api: 'novel', source: '', backend: 'horde', mode: 'text' });
    expect((await w.parts())[0]!.picks['connection/model']).toBeUndefined();
});

test('the status is that of the connection in use, whatever levels the page shows', async () => {
    const w = world({
        status: {
            tag: 'connection',
            key: ({ values }) => String(values['connection/url'] ?? ''),
            run: async ({ values }) =>
                values['connection/url'] === 'http://up' ? OK_M : { state: 'failed', error: data('No service.') },
        },
    });
    w.levels.user['connection/url'] = 'http://up';
    await w.act('settings.range', { from: 'default', to: 'default' });
    expect((await w.parts()).at(-1)!.status?.status).toEqual(OK_M);
});

test('the status is checked again when the settings it reads change, and a later read of the tab wins', async () => {
    const runs: string[] = [];
    const forces: boolean[] = [];
    const w = world({
        settleMs: 20,
        status: {
            tag: 'connection',
            key: ({ values }) => String(values['connection/url'] ?? ''),
            run: async ({ values, force }) => {
                const url = String(values['connection/url'] ?? '');
                runs.push(url);
                forces.push(force);
                return url === 'http://down' ? { state: 'failed', error: data('Unreachable.') } : OK_M;
            },
        },
    });
    w.levels.user['connection/url'] = 'http://up';
    const up = await w.parts();
    expect(up.map((part) => part.status)).toEqual([
        { tag: 'connection', status: { state: 'checking' } },
        { tag: 'connection', status: OK_M },
    ]);
    w.levels.user['connection/url'] = 'http://typing';
    const superseded = w.parts();
    w.levels.user['connection/url'] = 'http://down';
    const latest = await w.parts();
    expect((await superseded).map((part) => part.status?.status)).toEqual([{ state: 'checking' }]);
    expect(latest.at(-1)!.status).toEqual({ tag: 'connection', status: { state: 'failed', error: 'Unreachable.' } });
    expect(runs, 'the superseded read checked nothing').toEqual(['http://up', 'http://down']);
    await w.parts();
    expect(runs, 'a failed check is made again on the next read').toEqual(['http://up', 'http://down', 'http://down']);
    w.levels.user['connection/url'] = 'http://up';
    expect((await w.parts()).map((part) => part.status?.status)).toEqual([OK_M]);
    expect(await w.act('settings.live.recheck', {})).toEqual({ changed: ['settings.live'] });
    expect((await w.parts()).map((part) => part.status?.status)).toEqual([{ state: 'checking' }, OK_M]);
    expect(runs.at(-1), 'checked again with unchanged settings').toBe('http://up');
    expect(runs).toHaveLength(4);
    expect(forces, 'no read so far was asked for by the user').not.toContain(true);
    await w.act('settings.live.recheck', { force: true });
    await w.parts();
    expect(forces.at(-1), 'a user’s recheck reaches the sources').toBe(true);
    await w.act('settings.live.recheck', {});
    await w.parts();
    expect(forces.at(-1), 'once').toBe(false);
});

test('a source that edits saves a typed value and sets it, renames and removes, and its options are fetched again', async () => {
    const { source, fetches } = fakeSource([{ value: 'id-a', label: 'Key a' }]);
    const w = world({ sources: { secrets: source }, settleMs: 1 });
    Object.assign(w.connection, COMPATIBLE);
    await w.parts();
    expect(await w.act('settings.pick.create', { setting: 'connection/secret', level: 'user', value: 'b' })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    expect(w.writes.at(-1)).toMatchObject({ key: 'connection/secret', value: 'id-b' });
    expect(await w.act('settings.pick.create', { setting: 'connection/secret', level: 'user', value: 'bad' })).toEqual({
        rejected: 'Not a key.',
    });
    expect(await w.act('settings.pick.rename', { setting: 'connection/secret', value: 'id-a', label: 'Home' })).toEqual(
        {
            changed: ['settings', 'settings.live'],
        },
    );
    expect(await w.act('settings.pick.rename', { setting: 'connection/secret', value: 'id-x', label: 'X' })).toEqual({
        rejected: 'No such key.',
    });
    await w.act('settings.pick.remove', { setting: 'connection/secret', value: 'id-b' });
    expect((await w.parts()).at(-1)!.picks['connection/secret']?.options).toEqual([{ value: 'id-a', label: 'Home' }]);
    expect(fetches).toHaveLength(2);
    expect(await w.act('settings.pick.create', { setting: 'connection/model', level: 'user', value: 'm' })).toEqual({
        rejected: 'There is no such list.',
    });
});

test('a source is given the pick’s field, with the slot its declaration names', async () => {
    const seen: (string | undefined)[] = [];
    const w = world({
        settleMs: 1,
        sources: {
            secrets: {
                key: (_at, field) => field.setting,
                options: async (_at, field) => {
                    seen.push(`${field.setting}:${field.slot ?? ''}`);
                    return [];
                },
            },
        },
    });
    Object.assign(w.connection, { api: 'openai', source: 'openai', backend: 'openai', mode: 'chat' });
    await w.parts();
    expect(seen.sort()).toEqual(['connection/proxy_password:api_key_proxy', 'connection/secret:']);
});

test('gives the settings the page puts into effect, resolved across the levels, and no others', async () => {
    const w = world();
    w.levels.character['theme/main_text_color'] = 'rgb(1, 2, 3)';
    w.levels.user['theme/thumbnail_size'] = 200;
    w.levels.character['media_volume'] = 20;
    const applied = await w.applied();
    expect(applied['theme/main_text_color']).toBe('rgb(1, 2, 3)');
    expect(applied['theme/thumbnail_size']).toBe(200);
    expect(applied['media_volume']).toBe(20);
    expect(applied).not.toHaveProperty('chat/temperature');
});

test('marks the view of the settings in effect changed only by a write of one of them', async () => {
    const w = world();
    expect(await w.act('settings.set', { setting: 'theme/thumbnail_size', level: 'user', value: 200 })).toEqual({
        changed: ['settings', 'settings.live', 'settings.applied'],
    });
    expect(await w.act('settings.reset', { setting: 'media_autoplay', level: 'user' })).toEqual({
        changed: ['settings', 'settings.live', 'settings.applied'],
    });
    expect(await w.act('settings.set', { setting: 'chat/temperature', level: 'user', value: 0.4 })).toEqual({
        changed: ['settings', 'settings.live'],
    });
    const font: Statement = { set: { key: 'name', equals: 'theme/font_scale' }, aspect: 'value', value: 1.2 };
    expect(await w.act('settings.statements.add', { statement: font, level: 'user' })).toEqual({
        changed: ['settings', 'settings.live', 'settings.applied'],
    });
    expect(await w.act('settings.range', { from: 'default', to: 'character' })).toEqual({
        changed: ['settings', 'settings.live'],
    });
});

test('reads and writes a setting with an editor of its own, checking what it holds', async () => {
    const w = world();
    const write = (value: unknown) => w.act('settings.set', { setting: 'prompt/layout', level: 'user', value });
    expect((await w.view()).values['prompt/layout']).toHaveLength(PLACES.length);
    expect(await write([{ id: 'a', parent: 'gone' }])).toEqual({ rejected: 'a is part of gone, which doesn’t exist.' });
    expect(await write([{ id: 'a' }, { id: 'a' }])).toEqual({ rejected: 'Two sections have the id a.' });
    expect(
        await write([
            { id: 'a', parent: 'b' },
            { id: 'b', parent: 'a' },
        ]),
    ).toEqual({
        rejected: 'a is part of itself.',
    });
    expect(await write([{ id: 'chat_history' }])).toMatchObject({ changed: expect.arrayContaining(['settings']) });
    expect((await w.view()).values['prompt/layout']).toEqual([{ id: 'chat_history' }]);
    expect(await w.act('settings.set', { setting: 'theme/main_text_color', level: 'user', value: 5 })).toHaveProperty(
        'rejected',
    );
});
