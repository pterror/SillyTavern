import type { ChatOwner } from '@st/protocol';
import * as v from 'valibot';
import { LEVELS, LIMITS, actions, levelsIn, rangeWithin, samplerSelectOf } from './protocol.ts';
import type { HeldSettings, Level, LevelRange, PresentLevel, SettingsView, Statement } from './protocol.ts';
import { expect, test } from 'vite-plus/test';
import { settingsFeature } from './server.ts';
import type { Ports } from './server.ts';
import type { ActionContext, User } from '@st/server-ui';
import { NO_CONNECTION } from './model-limits.ts';
import type { LimitedConnection, ModelRecord } from './model-limits.ts';

const user: User = { handle: 'u', directories: { root: '/u' } };

const held = (settings: Record<string, unknown>): HeldSettings => ({
    connection: { main_api: settings['main_api'] },
    templates: { instruct: {}, context: {}, sysprompt: {}, reasoning: {} },
    apis: { nai_settings: {}, kai_settings: {} },
    completions: { oai_settings: {}, textgenerationwebui_settings: {} },
    theme: {},
    hashes: {},
});
const unswitchable: Pick<Ports, 'switchPreset' | 'held' | 'places' | 'covered' | 'statements' | 'editStatements'> = {
    switchPreset: async () => 'No.',
    held,
    places: async () => ({ members: {}, touching: {}, cycles: [] }),
    covered: async () => [],
    statements: async () => [],
    editStatements: async () => 'No.',
};

function world() {
    type Shipped = (typeof LEVELS)[number];
    const levels: Record<Shipped, Record<string, unknown>> = {
        default: {
            main_api: 'openai',
            'oai_settings.chat_completion_source': 'openai',
            'oai_settings.temp_openai': 1,
            'power_user.max_context_unlocked': false,
        },
        ...(Object.fromEntries(LEVELS.filter((level) => level !== 'default').map((level) => [level, {}])) as Record<
            Exclude<Shipped, 'default'>,
            Record<string, unknown>
        >),
    };
    const models: Record<string, ModelRecord[]> = {};
    // Returned by the `view` port alongside the settings.
    const connection: LimitedConnection = { ...NO_CONNECTION };
    const writes: { owner: ChatOwner | null; range: LevelRange; path: string; value: unknown }[] = [];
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
        async view(_context, _owner, range) {
            const inRange = levelsIn(range, LEVELS);
            const flat: Record<string, unknown> = {};
            const sources: Record<string, string> = {};
            for (const level of inRange) {
                for (const [path, value] of Object.entries(levels[level as Shipped])) {
                    flat[path] = value;
                    if (level !== 'default') sources[path] = level;
                }
            }
            return { settings: nest(flat), sources, connection: { ...connection } };
        },
        async write(_context, owner, range, entries) {
            batches.push(entries.length);
            for (const [path, value] of entries) {
                writes.push({ owner, range, path, value });
                const at = levels[range.to as Shipped];
                if (value === undefined) delete at[path];
                else at[path] = value;
            }
            return null;
        },
        levels: async (context, owner) => presentLevels(context.chat !== null, owner),
        switchPreset: async (_context, _owner, range, key, on) => {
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
        covered: async (_context, _owner, set) => {
            const names = (p: unknown): string[] => {
                const q = p as { key?: string; equals?: unknown; or?: unknown[] };
                if (q.key === 'name') return [String(q.equals)];
                return q.or?.flatMap(names) ?? [];
            };
            return names(set);
        },
        statements: async (_context, _owner, level) => lists[level] ?? null,
        editStatements: async (_context, _owner, level, change) => {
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
        ownerOf: async (_user, chat) => ({ avatar: `${chat.tree}.png` }),
        models: (_user, source) => models[source] ?? [],
        defaults: () => ({
            oai_settings: { temp_openai: 1, wi_format: '{{worldInfo}}' },
            world_info_settings: { world_info_depth: 2, world_info_min_activations: 0 },
        }),
        ...viewStatePorts(),
    };
    const feature = settingsFeature(ports);
    const context = (session = 's1', chat: { tree: string } | null = { tree: 'cara' }): ActionContext => ({
        user,
        session,
        actsFor: session,
        device: null,
        chat,
        upload: null,
    });
    const view = (session?: string) => feature.views['settings']!(context(session)) as Promise<SettingsView>;
    const act = (type: string, payload: unknown, session?: string) => feature.actions[type]!(context(session), payload);
    return { levels, writes, batches, switches, models, lists, connection, view, act };
}

// Tab levels, plus the chat and owner levels when a chat is open. The tab reads preset p1.
function presentLevels(chat: boolean, owner: ChatOwner | null): PresentLevel[] {
    const owners: Level[] = owner === null ? [] : 'avatar' in owner ? ['character'] : ['group'];
    const levels: Level[] = ['default', 'preset:p1', 'user', ...owners, ...(chat ? (['chat'] as const) : []), 'tab'];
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
    w.levels.user['oai_settings.temp_openai'] = 1.4;
    const view = await w.view();
    expect(view.values['oai_settings.temp_openai']).toBe(1.4);
    expect(view.sources['oai_settings.temp_openai']).toBe('user');
    expect(view.range).toEqual({ from: 'default', to: 'user' });
    expect(view.levels.map(({ level }) => level)).toEqual(['default', 'preset:p1', 'user', 'character', 'chat', 'tab']);
    expect(view.api).toEqual({ main: 'openai', source: 'openai', textgen: '', backend: 'openai', mode: 'chat' });
});

test('counts levels over the whole chat', async () => {
    const w = world();
    w.levels.character['oai_settings.temp_openai'] = 0.3;
    const view = await w.view();
    expect(view.values['oai_settings.temp_openai']).toBe(1);
    expect(view.counts.character).toBe(1);
});

test("writes a set to the range's top level for the tab's chat", async () => {
    const w = world();
    expect(await w.act('settings.range', { from: 'default', to: 'character' })).toEqual({ changed: ['settings'] });
    await w.act('settings.set', { path: 'oai_settings.temp_openai', value: 0.7 });
    expect(w.writes.at(-1)).toEqual({
        owner: { avatar: 'cara.png' },
        range: { from: 'default', to: 'character' },
        path: 'oai_settings.temp_openai',
        value: 0.7,
    });
    expect((await w.view('s2')).range).toEqual({ from: 'default', to: 'user' });
    expect((await w.view('s1')).sources['oai_settings.temp_openai']).toBe('character');
});

test('rejects an invalid value without writing', async () => {
    const w = world();
    expect(await w.act('settings.set', { path: 'oai_settings.temp_openai', value: 'hot' })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('settings.set', { path: 'oai_settings.temp_openai', value: 99 })).toMatchObject({
        rejected: expect.stringMatching(/at most/),
    });
    expect(await w.act('settings.set', { path: 'oai_settings.names_behavior', value: 7 })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('settings.set', { path: 'nowhere.at_all', value: 1 })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(w.writes).toEqual([]);
});

test('rejects a context size past the locked limit until unlocked', async () => {
    const w = world();
    const big = LIMITS.context.locked.max + 64;
    expect(await w.act('settings.set', { path: 'max_context', value: big })).toMatchObject({
        rejected: expect.any(String),
    });
    w.levels.user['power_user.max_context_unlocked'] = true;
    expect(await w.act('settings.set', { path: 'max_context', value: big })).toEqual({ changed: ['settings'] });
    expect((await w.view()).ranges['max_context']).toEqual(LIMITS.context.unlocked);
});

test('removes a value at the top level but not from the defaults', async () => {
    const w = world();
    w.levels.user['oai_settings.temp_openai'] = 1.4;
    await w.act('settings.unset', { path: 'oai_settings.temp_openai' });
    expect((await w.view()).values['oai_settings.temp_openai']).toBe(1);
    await w.act('settings.range', { from: 'default', to: 'default' });
    expect(await w.act('settings.unset', { path: 'oai_settings.temp_openai' })).toMatchObject({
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
    expect(view.ranges['openai_max_context']?.max).toBe(200_000);
    expect(view.ranges['temp_openai']?.max).toBe(1);
    expect(await w.act('settings.set', { path: 'oai_settings.temp_openai', value: 1.5 })).toMatchObject({
        rejected: expect.stringMatching(/at most 1/),
    });
    w.connection.source = 'cohere';
    expect((await w.view()).ranges['pres_pen_openai']).toMatchObject({ min: 0, max: 1 });
    Object.assign(w.connection, { source: 'openrouter', model: 'x/y' });
    w.models['openrouter'] = [{ id: 'x/y', context_length: 32_000 }];
    view = await w.view();
    expect(view.ranges['openai_max_context']?.max).toBe(32_000);
    expect(await w.act('settings.set', { path: 'oai_settings.openai_max_context', value: 40_000 })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('rejects a value beyond a named range', async () => {
    const w = world();
    expect(await w.act('settings.set', { path: 'oai_settings.tool_call_recurse_limit', value: 500 })).toMatchObject({
        rejected: expect.any(String),
    });
});

test("resets to the app default at the range's top", async () => {
    const w = world();
    w.levels.user['oai_settings.wi_format'] = 'mine {{worldInfo}}';
    expect(await w.act('settings.reset', { path: 'oai_settings.wi_format' })).toEqual({ changed: ['settings'] });
    expect(w.writes.at(-1)).toMatchObject({ path: 'oai_settings.wi_format', value: '{{worldInfo}}' });
});

test('falls back to the app default when no level sets a field', async () => {
    const w = world();
    const view = await w.view();
    expect(view.values['oai_settings.wi_format']).toBe('{{worldInfo}}');
    expect(view.sources['oai_settings.wi_format']).toBeUndefined();
});

test('follows the text backend for top K off and mirostat modes', async () => {
    const w = world();
    w.connection.textType = 'aphrodite';
    let view = await w.view();
    expect(view.ranges['top_k_textgenerationwebui']).toMatchObject({ min: -1 });
    expect(view.ranges['mirostat_mode_textgenerationwebui']).toMatchObject({ step: 2 });
    expect(await w.act('settings.set', { path: 'textgenerationwebui_settings.mirostat_mode', value: 1 })).toMatchObject(
        {
            rejected: expect.any(String),
        },
    );
    w.connection.textType = 'llamacpp';
    view = await w.view();
    expect(view.ranges['top_k_textgenerationwebui']).toMatchObject({ min: 0 });
});

test('writes every sampler at once on neutralize', async () => {
    const w = world();
    w.connection.textType = 'vllm';
    expect(await w.act('settings.neutralize', {})).toEqual({ changed: ['settings'] });
    expect(w.batches).toEqual([expect.any(Number)]);
    expect(w.batches[0]).toBeGreaterThan(40);
    expect(w.levels.user['textgenerationwebui_settings.top_k']).toBe(-1);
    expect(w.levels.user['textgenerationwebui_settings.temp']).toBe(1);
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
    expect(w.writes.at(-1)).toMatchObject({ owner: { avatar: 'cara.png' }, range: { to: 'character' } });
    expect(samplerSelectOf(await w.view())).toEqual({ manual: true, visible: ['temp'] });
    await w.act('settings.samplers.import', { tabby: { manual: true, visible: ['min_p'] } });
    expect(w.writes.at(-1)).toMatchObject({ owner: null, range: { to: 'user' } });
    await w.act('settings.range', { from: 'default', to: 'user' });
    expect(samplerSelectOf(await w.view())).toEqual({ manual: false, visible: [] });
});

test('answers a write that has no place at the top level with why', async () => {
    const refusing = settingsFeature({
        view: async () => ({ settings: {}, sources: {} }),
        write: async () => 'No place.',
        levels: async () => presentLevels(false, null),
        ...unswitchable,
        ownerOf: async () => null,
        models: () => [],
        defaults: () => ({}),
        ...viewStatePorts(),
    });
    const context: ActionContext = { user, session: 's1', actsFor: 's1', device: null, chat: null, upload: null };
    for (const [type, payload] of [
        ['settings.set', { path: 'oai_settings.temp_openai', value: 0.5 }],
        ['settings.unset', { path: 'oai_settings.temp_openai' }],
        ['settings.reset', { path: 'oai_settings.temp_openai' }],
        ['settings.samplers', { manual: true, backend: 'ooba' }],
    ] as const) {
        expect(await refusing.actions[type]!(context, payload)).toEqual({ rejected: 'No place.' });
    }
});

test('fits the context to a model in one write', async () => {
    const w = world();
    expect(await w.act('settings.fitContext', { size: 4096 })).toEqual({ changed: ['settings'] });
    expect(w.levels.user['max_context']).toBe(4096);
    expect(w.levels.user['power_user.max_context_unlocked']).toBeUndefined();
    await w.act('settings.fitContext', { size: 32768 });
    expect(w.batches.at(-1)).toBe(2);
    expect(w.levels.user['power_user.max_context_unlocked']).toBe(true);
    expect(await w.act('settings.fitContext', { size: 10_000_000 })).toMatchObject({ rejected: expect.any(String) });
});

const DEPTH = 'world_info_settings.world_info_depth';
const LEAST = 'world_info_settings.world_info_min_activations';
const ROUNDS = 'world_info_settings.world_info_max_recursion_steps';

test('requires a World Info count to be a whole number in range', async () => {
    const w = world();
    for (const [path, value] of [
        [DEPTH, 1001],
        [DEPTH, -1],
        [DEPTH, 2.5],
        ['world_info_settings.world_info_budget', 0],
        ['world_info_settings.world_info_budget', 101],
        [ROUNDS, 11],
        ['world_info_settings.world_info_character_strategy', 3],
        ['world_info_settings.world_info_recursive', 1],
    ] as const)
        expect(await w.act('settings.set', { path, value }), `${path} ${value}`).toMatchObject({
            rejected: expect.any(String),
        });
    expect(w.writes).toEqual([]);
    await w.act('settings.set', { path: DEPTH, value: 1000 });
    expect(w.writes.at(-1)).toMatchObject({ path: DEPTH, value: 1000 });
});

test('keeps look-back and entry rounds mutually exclusive', async () => {
    const w = world();
    w.levels.user[ROUNDS] = 3;
    await w.act('settings.set', { path: LEAST, value: 4 });
    expect(w.batches).toEqual([2]);
    expect((await w.view()).values).toMatchObject({ [LEAST]: 4, [ROUNDS]: 0 });
    await w.act('settings.set', { path: ROUNDS, value: 2 });
    expect((await w.view()).values).toMatchObject({ [LEAST]: 0, [ROUNDS]: 2 });
    await w.act('settings.set', { path: ROUNDS, value: 0 });
    await w.act('settings.set', { path: LEAST, value: 0 });
    expect(w.batches).toEqual([2, 2, 1, 1]);
});

test("resends dependent views when a tab's range changes", async () => {
    const feature = settingsFeature(
        {
            view: async () => ({ settings: {}, sources: {} }),
            write: async () => null,
            levels: async () => presentLevels(false, null),
            ...unswitchable,
            ownerOf: async () => null,
            models: () => [],
            defaults: () => ({}),
            ...viewStatePorts(),
        },
        { followRange: ['presets'] },
    );
    const context: ActionContext = { user, session: 's1', actsFor: 's1', device: null, chat: null, upload: null };
    expect(await feature.tabRange(context)).toEqual({ from: 'default', to: 'user' });
    expect(await feature.actions['settings.range']!(context, { from: 'default', to: 'tab' })).toEqual({
        changed: ['settings', 'presets'],
    });
    expect(await feature.tabRange(context)).toEqual({ from: 'default', to: 'tab' });
    expect(await feature.tabRange({ ...context, session: 's2' })).toEqual({ from: 'default', to: 'user' });
});

test('offers only the levels the tab has, and reads a range within them', async () => {
    const w = world();
    expect(await w.act('settings.range', { from: 'default', to: 'group' })).toMatchObject({
        rejected: 'This tab has no “Group” level.',
    });
    expect(await w.act('settings.range', { from: 'user', to: 'chat' })).toEqual({ changed: ['settings'] });
    w.levels.chat['oai_settings.temp_openai'] = 0.2;
    const view = await w.view();
    expect(view.range).toEqual({ from: 'user', to: 'chat' });
    expect(view.values['oai_settings.temp_openai']).toBe(0.2);
    expect(view.sources['oai_settings.temp_openai']).toBe('chat');
    expect(view.counts.chat).toBe(1);
    await w.act('settings.unset', { path: 'oai_settings.temp_openai' });
    expect(w.writes.at(-1)).toMatchObject({ range: { from: 'user', to: 'chat' }, value: undefined });
});

test("moves a range's ends inward onto the levels a tab has", () => {
    const solo: Level[] = ['default', 'preset:p1', 'user', 'character', 'chat', 'tab'];
    expect(rangeWithin({ from: 'default', to: 'group' }, solo)).toEqual({ from: 'default', to: 'character' });
    expect(rangeWithin({ from: 'device', to: 'tab' }, solo)).toEqual({ from: 'character', to: 'tab' });
    expect(rangeWithin({ from: 'bookmarks', to: 'bookmarks' }, solo)).toEqual({ from: 'character', to: 'character' });
});

test('places each preset level below the level that has it above, and leaves a gone preset for the default end', () => {
    const levels: Level[] = ['default', 'preset:a', 'user', 'preset:b', 'character', 'tab'];
    expect(rangeWithin({ from: 'preset:b', to: 'tab' }, levels)).toEqual({ from: 'preset:b', to: 'tab' });
    expect(rangeWithin({ from: 'device', to: 'group' }, levels)).toEqual({ from: 'character', to: 'character' });
    expect(rangeWithin({ from: 'preset:gone', to: 'preset:gone' }, levels)).toEqual({ from: 'default', to: 'user' });
    expect(rangeWithin({ from: 'default', to: 'preset:a' }, levels)).toEqual({ from: 'default', to: 'preset:a' });
});

test("switches a preset at the range's top level, resending the views that follow the range", async () => {
    const w = world();
    await w.act('settings.range', { from: 'default', to: 'character' });
    expect(await w.act('settings.switch', { level: 'preset:p1', on: true })).toEqual({ changed: ['settings'] });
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
        changed: ['settings'],
    });
    expect(
        await w.act('settings.statements.add', { statement: { set, aspect: 'on:preset:p1', value: 'yes' } }),
    ).toMatchObject({ rejected: expect.any(String) });
    expect(
        await w.act('settings.statements.add', { statement: { set, aspect: 'meta:name', value: 'x' } }),
    ).toMatchObject({ rejected: expect.any(String) });
    expect(await w.act('settings.statements.add', { statement: { set, aspect: 'meta:tags', value: ['x'] } })).toEqual({
        changed: ['settings'],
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
    expect(await w.act('settings.statements.move', { from: 0, to: 1, saw: first })).toEqual({ changed: ['settings'] });
    expect(w.lists.user).toEqual([second, first]);
    expect(await w.act('settings.statements.remove', { at: 1, saw: first })).toEqual({ changed: ['settings'] });
    expect(w.lists.user).toEqual([second]);
    await w.act('settings.range', { from: 'default', to: 'default' });
    expect(await w.act('settings.statements.remove', { at: 0, saw: second })).toEqual({
        rejected: 'Defaults can’t be changed.',
    });
    expect((await w.view()).statements).toBeNull();
});

test('names the narrowest level switching each preset on, and never reads a range ending on a preset', async () => {
    const w = world();
    const on = (value: boolean) => ({ set: true, aspect: 'on:preset:p1', value });
    expect((await w.view()).switches).toEqual({});
    w.lists['user'] = [on(true)];
    w.lists['character'] = [on(false)];
    expect((await w.view()).switches).toEqual({ 'preset:p1': 'user' });
    w.lists['chat'] = [on(true)];
    expect((await w.view()).switches).toEqual({ 'preset:p1': 'chat' });
    await w.act('settings.range', { from: 'default', to: 'preset:p1' });
    expect((await w.view()).range).toEqual({ from: 'default', to: 'user' });
});

test("edits a preset's statements when named, not the range's top level", async () => {
    const w = world();
    const statement = { set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 0.5 };
    expect(await w.act('settings.statements.add', { statement, level: 'preset:p1' })).toEqual({
        changed: ['settings'],
    });
    expect(w.lists['preset:p1']).toEqual([statement]);
    expect(w.lists['user']).toBeUndefined();
    await w.act('settings.statements.remove', { at: 0, saw: statement, level: 'preset:p1' });
    expect(w.lists['preset:p1']).toEqual([]);
    expect(v.safeParse(actions['settings.statements.add'], { statement, level: 'user' }).success).toBe(false);
});
