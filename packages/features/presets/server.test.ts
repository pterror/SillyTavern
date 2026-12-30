import { expect, test } from 'vite-plus/test';
import { data } from '@st/protocol/test-data';
import type { ActionContext } from '@st/server-ui';
import { presetsFeature } from './server.ts';
import type { Ports, Scope } from './server.ts';
import type { AnyPreset } from './protocol.ts';

const preset = (name: string, settings: Record<string, unknown>): AnyPreset => ({
    key: name,
    name: data(name),
    settings,
    statements: [],
    group: 'other',
});

function world() {
    let range = { from: 'default', to: 'user' };
    const scopes: Scope[] = [];
    const applied: string[] = [];
    let all: AnyPreset[] = [preset('A', { x: 1 })];
    const ports: Ports = {
        scopeOf: async (context) => ({
            ...context,
            character: context.chat ? '7' : null,
            range,
            applyRange: range,
        }),
        all: async () => structuredClone(all),
        create: async (_scope, name, from) => {
            all.push(preset(name, from === null ? {} : { from }));
            return null;
        },
        builtIn: () => [{ id: 'instruct/ChatML', name: data('ChatML'), label: 'Instruct' }],
        createBuiltIn: async (_user, name, id) => {
            all.push(preset(name, { builtIn: id }));
            return null;
        },
        renamePreset: async (_user, name, to) => {
            const preset = all.find((p) => p.name === name);
            if (!preset) return 'gone';
            preset.name = data(to);
            return null;
        },
        removePreset: async (_user, name) => {
            all = all.filter((p) => p.name !== name);
            return null;
        },
        putPreset: async (_user, name, settings) => {
            all = [...all.filter((p) => p.name !== name), preset(name, settings)];
            return null;
        },
        applyPreset: async (scope, name, show) => {
            scopes.push(scope);
            if (!all.some((p) => p.name === name)) return 'The preset no longer exists.';
            applied.push(`${name}${show ? ' shown' : ''}`);
            return null;
        },
        importUpstream: async (_user, kind, name, file) => {
            if (kind === 'preset' && Object.keys(file).length === 0) return { refused: 'Empty.' };
            all = [...all.filter((p) => p.name !== name), preset(name, { ...file })];
            return { warnings: name === 'Lossy' ? ['part left out'] : [] };
        },
        exportUpstream: async (_scope, kinds) => ({
            files: Object.fromEntries(kinds.map((kind) => [kind, { name: 'A' }])),
            warnings: ['a loss'],
        }),
        isApplied: (name) => name.startsWith('theme/'),
    };
    const feature = presetsFeature(ports);
    const context: ActionContext = {
        user: { handle: 'u', directories: { root: '/u' } },
        session: 's',
        actsFor: 's',
        device: null,
        chat: null,
        upload: null,
    };
    const act = (type: string, payload: Record<string, unknown>) => feature.actions[type]!(context, payload);
    return {
        all: () => all,
        applied,
        scopes,
        feature,
        context,
        act,
        rangeTo: (to: string) => {
            range = { from: 'default', to };
        },
    };
}

test('creates, renames, imports and deletes in the list of every preset', async () => {
    const w = world();
    expect(await w.act('presets.all.create', { name: 'A' })).toHaveProperty('rejected');
    expect(await w.act('presets.all.create', { name: 'B', from: 'user' })).toEqual({
        changed: ['presets', 'settings'],
    });
    expect(w.all().find((p) => p.name === 'B')?.settings).toEqual({ from: 'user' });
    await w.act('presets.all.create', { name: 'D', builtIn: 'instruct/ChatML' });
    expect(w.all().find((p) => p.name === 'D')?.settings).toEqual({ builtIn: 'instruct/ChatML' });
    await w.act('presets.all.rename', { name: 'B', to: 'C' });
    expect(await w.act('presets.all.import', { name: 'C', settings: { y: 2 }, overwrite: false })).toHaveProperty(
        'rejected',
    );
    await w.act('presets.all.import', { name: 'C', settings: { y: 2 }, overwrite: true });
    expect(w.all().find((p) => p.name === 'C')?.settings).toEqual({ y: 2 });
    await w.act('presets.all.delete', { name: 'C' });
    expect(w.all().map((p) => p.name)).toEqual(['A', 'D']);
});

test("switches a preset on in the tab's chat and range, never at the defaults", async () => {
    const w = world();
    w.rangeTo('character');
    await w.feature.actions['presets.all.switchOn']!({ ...w.context, chat: { tree: '1' } }, { name: 'A' });
    expect(w.scopes).toEqual([
        {
            ...w.context,
            chat: { tree: '1' },
            character: '7',
            range: { from: 'default', to: 'character' },
            applyRange: { from: 'default', to: 'character' },
        },
    ]);
    expect(await w.act('presets.all.switchOn', { name: 'gone' })).toEqual({ rejected: 'The preset no longer exists.' });
    w.rangeTo('default');
    expect(await w.act('presets.all.switchOn', { name: 'A' })).toEqual({ rejected: 'Defaults can’t be changed.' });
    expect(w.applied).toEqual(['A']);
});

test('imports an upstream file as a preset it then shows, answering what was left out', async () => {
    const w = world();
    expect(await w.act('presets.upstream.import', { kind: 'instruct', name: 'Lossy', file: { a: 1 } })).toEqual({
        changed: ['presets', 'settings'],
        outcome: { warnings: ['part left out'] },
    });
    expect(w.all().find((p) => p.name === 'Lossy')?.settings).toEqual({ a: 1 });
    expect(await w.act('presets.upstream.import', { kind: 'preset', name: 'Empty', file: {} })).toEqual({
        rejected: 'Empty.',
    });
    expect(w.applied).toEqual(['Lossy shown']);
    w.rangeTo('default');
    await w.act('presets.upstream.import', { kind: 'openai', name: 'Kept', file: { a: 1 }, on: false });
    expect(w.all().find((p) => p.name === 'Kept')?.settings).toEqual({ a: 1 });
    expect(w.applied).toEqual(['Lossy shown']);
    expect(await w.act('presets.upstream.import', { kind: 'instruct', name: 'D', file: { a: 1 } })).toEqual({
        rejected: 'Defaults can’t be changed.',
    });
    expect(w.all().some((p) => p.name === 'D')).toBe(false);
});

test('exports the kinds asked for and changes nothing', async () => {
    const w = world();
    expect(await w.act('presets.upstream.export', { kinds: ['instruct', 'preset'] })).toEqual({
        changed: [],
        outcome: { files: { instruct: { name: 'A' }, preset: { name: 'A' } }, warnings: ['a loss'] },
    });
});

test('marks the token settings’ view changed only when the preset changed or switched on holds a token setting', async () => {
    const w = world();
    const changed = { changed: ['presets', 'settings'] };
    const applied = { changed: ['presets', 'settings', 'settings.applied'] };
    expect(await w.act('presets.all.switchOn', { name: 'A' })).toEqual(changed);
    expect(
        await w.act('presets.all.import', {
            name: 'Look',
            settings: { 'theme/thumbnail_size': 200 },
            overwrite: false,
        }),
    ).toEqual(applied);
    expect(await w.act('presets.all.switchOn', { name: 'Look' })).toEqual(applied);
    expect(await w.act('presets.all.rename', { name: 'Look', to: 'Big' })).toEqual(changed);
    expect(await w.act('presets.all.import', { name: 'Big', settings: { x: 2 }, overwrite: true })).toEqual(applied);
    expect(await w.act('presets.all.delete', { name: 'Big' })).toEqual(changed);
    expect(await w.act('presets.all.delete', { name: 'A' })).toEqual(changed);
});
