import { expect, test } from 'vite-plus/test';
import type { ActionContext } from '@st/server-ui';
import { presetsArea } from './server.ts';
import type { Ports, Scope } from './server.ts';
import { FAMILIES } from './protocol.ts';
import type { AnyPreset, Catalog, PresetsView } from './protocol.ts';

function world() {
    const catalogs = Object.fromEntries(
        FAMILIES.map((family) => [
            family,
            {
                selected: 'A',
                presets: [
                    { name: 'A', data: { temperature: 1 } },
                    { name: 'B', data: { temperature: 2 } },
                ],
            },
        ]),
    ) as unknown as PresetsView;
    let fail = false;
    let range = { from: 'default', to: 'user' };
    const selections: string[] = [];
    const scopes: Scope[] = [];
    let all: AnyPreset[] = [{ name: 'A', settings: { x: 1 }, on: true }];
    const ports: Ports = {
        scopeOf: async (context) => ({
            ...context,
            owner: context.chat ? { avatar: 'Cara.png' } : null,
            range,
        }),
        settingsHashes: async () => ({}),
        list: async (_user, family) => structuredClone(catalogs[family]),
        select: async (scope, family, name) => {
            scopes.push(scope);
            catalogs[family].selected = name;
            selections.push(name);
            return null;
        },
        current: async () => ({ temperature: 0.4 }),
        save: async (_user, family, preset) => {
            if (fail) return null;
            catalogs[family].presets = [
                ...catalogs[family].presets.filter((item) => item.name !== preset.name),
                preset,
            ];
            return { name: preset.name, warnings: preset.name === 'Lossy' ? ['part left out'] : [] };
        },
        rename: async (_user, family, name, to) => {
            if (catalogs[family].presets.some((preset) => preset.name === to)) return null;
            catalogs[family].presets.find((preset) => preset.name === name)!.name = to;
            return to;
        },
        remove: async (_user, family, name) => {
            if (fail) return false;
            catalogs[family].presets = catalogs[family].presets.filter((preset) => preset.name !== name);
            return true;
        },
        defaults: async (_user, _family, name) => (name === 'A' ? { temperature: 1 } : null),
        order: async (_scope, family, names) => {
            const catalog: Catalog = catalogs[family];
            catalog.presets = names.map((name) => catalog.presets.find((preset) => preset.name === name)!);
            return null;
        },
        connection: async () => ({ main_api: 'openai' }),
        all: async () => structuredClone(all),
        create: async (_scope, name, from) => {
            all.push({ name, settings: from === null ? {} : { from }, on: false });
            return null;
        },
        renamePreset: async (_user, name, to) => {
            const preset = all.find((p) => p.name === name);
            if (!preset) return 'gone';
            preset.name = to;
            return null;
        },
        removePreset: async (_user, name) => {
            all = all.filter((p) => p.name !== name);
            return null;
        },
        putPreset: async (_user, name, settings) => {
            all = [...all.filter((p) => p.name !== name), { name, settings, on: false }];
            return null;
        },
        switchPreset: async (scope, name, on) => {
            scopes.push(scope);
            all.find((p) => p.name === name)!.on = on;
            return null;
        },
    };
    const area = presetsArea(ports);
    const context: ActionContext = {
        user: { handle: 'u', directories: { root: '/u' } },
        session: 's',
        actsFor: 's',
        device: null,
        chat: null,
        upload: null,
    };
    const act = (type: string, payload: Record<string, unknown>) =>
        area.actions[type]!(context, { family: 'openai', ...payload });
    return {
        all: () => all,
        catalogs,
        selections,
        scopes,
        area,
        context,
        act,
        fail: () => {
            fail = true;
        },
        rangeTo: (to: string) => {
            range = { from: 'default', to };
        },
    };
}

test('picks no connection profile, and selects none after deleting the one in use', async () => {
    const w = world();
    const act = (type: string, payload: Record<string, unknown>) =>
        w.area.actions[type]!(w.context, { family: 'connection', ...payload });
    expect(await act('presets.select', { name: '' })).toEqual({ changed: ['presets', 'settings'] });
    expect(w.catalogs.connection.selected).toBe('');
    await act('presets.select', { name: 'A' });
    await act('presets.delete', { name: 'A' });
    expect(w.catalogs.connection.selected).toBe('');
    expect(await w.act('presets.select', { name: '' })).toHaveProperty('rejected');
});

test('rejects selecting a missing preset', async () => {
    const w = world();
    expect(await w.act('presets.select', { name: 'gone' })).toHaveProperty('rejected');
    expect(w.selections).toEqual([]);
});

test('saves current server settings and keeps the preset on a failed write', async () => {
    const w = world();
    await w.act('presets.save', { name: 'Mine' });
    expect(w.catalogs.openai.presets.find((preset) => preset.name === 'Mine')?.data).toEqual({ temperature: 0.4 });
    w.fail();
    expect(await w.act('presets.save', { name: 'Lost' })).toHaveProperty('rejected');
    expect(w.catalogs.openai.selected).toBe('Mine');
});

test('rejects an unexpected import collision', async () => {
    const w = world();
    expect(await w.act('presets.import', { name: 'A', data: { temperature: 5 }, overwrite: false })).toHaveProperty(
        'rejected',
    );
    expect(w.catalogs.openai.presets[0]?.data).toEqual({ temperature: 1 });
});

test('answers an import with what of it could not be imported', async () => {
    const w = world();
    expect(await w.act('presets.import', { name: 'Lossy', data: { temperature: 5 }, overwrite: false })).toMatchObject({
        outcome: { warnings: ['part left out'] },
    });
    expect(
        await w.act('presets.import', { name: 'Whole', data: { temperature: 5 }, overwrite: false }),
    ).not.toHaveProperty('outcome');
});

test('keeps the selection on a failed delete and clears it after the last', async () => {
    const w = world();
    w.fail();
    expect(await w.act('presets.delete', { name: 'A' })).toHaveProperty('rejected');
    expect(w.catalogs.openai.selected).toBe('A');
    const next = world();
    await next.act('presets.delete', { name: 'B' });
    await next.act('presets.delete', { name: 'A' });
    expect(next.catalogs.openai.selected).toBe('');
});

test('keeps the selection on rename and rejects a taken name', async () => {
    const w = world();
    expect(await w.act('presets.rename', { name: 'A', to: 'B' })).toHaveProperty('rejected');
    await w.act('presets.rename', { name: 'A', to: 'Renamed' });
    expect(w.catalogs.openai.selected).toBe('Renamed');
});

test("reloads a custom preset or writes a shipped one's defaults on restore", async () => {
    const w = world();
    await w.act('presets.restore', { name: 'B' });
    expect(w.selections).toEqual(['B']);
    await w.act('presets.restore', { name: 'A' });
    expect(w.catalogs.openai.presets.find((preset) => preset.name === 'A')?.data).toEqual({ temperature: 1 });
});

test('requires exactly the current names to reorder', async () => {
    const w = world();
    for (const names of [['A'], ['A', 'A'], ['A', 'gone']])
        expect(await w.act('presets.order', { names })).toHaveProperty('rejected');
    await w.act('presets.order', { names: ['B', 'A'] });
    expect(w.catalogs.openai.presets.map((preset) => preset.name)).toEqual(['B', 'A']);
});

test('rejects selection changes when the range ends at the defaults', async () => {
    const { act, catalogs, selections, rangeTo } = world();
    rangeTo('default');
    for (const [type, payload] of [
        ['presets.select', { name: 'B' }],
        ['presets.save', { name: 'C', activate: true }],
        ['presets.rename', { name: 'A', to: 'Z' }],
        ['presets.delete', { name: 'A' }],
    ] as const)
        expect(await act(type, payload)).toEqual({ rejected: 'Defaults can’t be changed.' });
    expect(selections).toEqual([]);
    expect(catalogs.openai.presets.map((preset) => preset.name)).toEqual(['A', 'B']);
});

test("scopes a selection to the tab's chat and range", async () => {
    const { area, context, scopes, rangeTo } = world();
    rangeTo('character');
    await area.actions['presets.select']!({ ...context, chat: { tree: '1' } }, { family: 'openai', name: 'B' });
    expect(scopes).toEqual([
        { ...context, chat: { tree: '1' }, owner: { avatar: 'Cara.png' }, range: { from: 'default', to: 'character' } },
    ]);
});

test('creates, renames, imports, switches and deletes in the list of every preset', async () => {
    const w = world();
    const act = (type: string, payload: Record<string, unknown>) => w.area.actions[type]!(w.context, payload);
    expect(await act('presets.all.create', { name: 'A' })).toHaveProperty('rejected');
    expect(await act('presets.all.create', { name: 'B', from: 'user' })).toEqual({ changed: ['presets', 'settings'] });
    expect(w.all().find((p) => p.name === 'B')?.settings).toEqual({ from: 'user' });
    await act('presets.all.rename', { name: 'B', to: 'C' });
    expect(await act('presets.all.import', { name: 'C', settings: { y: 2 }, overwrite: false })).toHaveProperty(
        'rejected',
    );
    await act('presets.all.import', { name: 'C', settings: { y: 2 }, overwrite: true });
    expect(w.all().find((p) => p.name === 'C')?.settings).toEqual({ y: 2 });
    await act('presets.all.switch', { name: 'C', on: true });
    expect(w.all().find((p) => p.name === 'C')?.on).toBe(true);
    w.rangeTo('default');
    expect(await act('presets.all.switch', { name: 'C', on: false })).toEqual({
        rejected: 'Defaults can’t be changed.',
    });
    await act('presets.all.delete', { name: 'C' });
    expect(w.all().map((p) => p.name)).toEqual(['A']);
});
