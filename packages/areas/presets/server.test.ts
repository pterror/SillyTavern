import { expect, test } from 'vite-plus/test';
import type { ActionContext } from '@st/server-ui';
import { presetsArea } from './server.ts';
import type { Ports, Scope } from './server.ts';
import { FAMILIES } from './protocol.ts';
import type { Catalog, PresetsView } from './protocol.ts';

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
    const profiles = { selected: '', names: ['Local'] };
    const scopes: Scope[] = [];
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
        profiles: async () => structuredClone(profiles),
        connection: async () => ({ main_api: 'openai' }),
        selectProfile: async (_scope, name) => {
            profiles.selected = name;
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
        catalogs,
        profiles,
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

test('picks a connection profile, or none, and refuses a missing one or the defaults', async () => {
    const w = world();
    const pick = (name: string) => w.area.actions['presets.profile']!(w.context, { name });
    expect(await pick('Local')).toEqual({ changed: ['presets', 'settings'] });
    expect(w.profiles.selected).toBe('Local');
    expect(await pick('gone')).toHaveProperty('rejected');
    expect(await pick('')).toEqual({ changed: ['presets', 'settings'] });
    expect(w.profiles.selected).toBe('');
    w.rangeTo('default');
    expect(await pick('Local')).toHaveProperty('rejected');
    expect(((await w.area.views['presets']!(w.context)) as PresetsView).profiles).toEqual({
        selected: '',
        names: ['Local'],
    });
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
