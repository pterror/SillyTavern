import type { Backup, InUseView, PersonasView } from './protocol.ts';
import { expect, test } from 'vite-plus/test';
import { personasFeature, recordOf } from './server.ts';
import type { Image, PersonaRecord, Ports, Range } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };

const LEVELS = ['default', 'preset:p1', 'user', 'device', 'world', 'character', 'bookmarks', 'chat', 'tab'];

// Fake ports over `personas` and per-level `persona` settings. The narrowest level in range wins, as in the settings
// cascade.
function world(personas: Record<string, PersonaRecord>, levels: Record<string, string> = {}) {
    const state = {
        personas: { ...personas },
        images: Object.fromEntries(
            Object.keys(personas).map((avatar): [string, Image] => [
                avatar,
                { url: `User Avatars/${avatar}`, thumbnail: `thumb/${avatar}`, crop: null },
            ]),
        ),
        levels: { ...levels },
        options: {} as Record<string, Record<string, unknown>>,
        range: { from: 'default', to: 'user' } as Range,
        made: 0,
        characters: { 'Bob.png': 'Bob' } as Record<string, string>,
    };
    const ports: Ports = {
        personas: async () =>
            Object.entries(state.personas).map(([avatar, record], i) => ({ avatar, record, thing: String(i + 1) })),
        write: async (_c, change) => {
            for (const { avatar, record } of change.set ?? []) state.personas[avatar] = record;
            for (const avatar of change.delete ?? []) delete state.personas[avatar];
        },
        images: {
            list: async () => state.images,
            save: async (_u, _upload, avatar) => {
                const to = avatar ?? `new${++state.made}.png`;
                state.images[to] = { url: to, thumbnail: to, crop: null };
                return to;
            },
            copy: async (_u, _from, to) => {
                const made = to ?? `new${++state.made}.png`;
                state.images[made] = { url: made, thumbnail: made, crop: null };
                return made;
            },
            fromCharacter: async (_u, character, to) => {
                if (!(character in state.characters)) return false;
                state.images[to] = { url: to, thumbnail: to, crop: null };
                return true;
            },
            remove: async (_u, avatar) => void delete state.images[avatar],
            crop: async (_u, avatar, crop) => {
                const image = state.images[avatar];
                if (!image) return false;
                image.crop = crop;
                return true;
            },
        },
        characterName: async (_u, character) => state.characters[character] ?? null,
        inUse: {
            read: async (_c, range) => {
                const { from, to } = range ?? { from: 'default', to: 'tab' };
                let found = { avatar: null as string | null, level: null as string | null };
                for (const level of LEVELS.slice(LEVELS.indexOf(from), LEVELS.indexOf(to) + 1)) {
                    const avatar = state.levels[level];
                    if (avatar !== undefined) found = { avatar, level };
                }
                return found;
            },
            write: async (_c, range, avatar) => {
                if (avatar === undefined) delete state.levels[range.to];
                else state.levels[range.to] = avatar;
                return null;
            },
        },
        filledNames: async (_context, texts) => texts.map(({ persona, text }) => text.replaceAll('{{user}}', persona)),
        options: {
            read: async (_c, range) => {
                const { from, to } = range;
                const found: Record<string, unknown> = {};
                for (const level of LEVELS.slice(LEVELS.indexOf(from), LEVELS.indexOf(to) + 1))
                    Object.assign(found, state.options[level]);
                return found;
            },
            write: async (_c, range, change) => {
                const at = (state.options[range.to] ??= {});
                for (const [field, value] of Object.entries(change)) {
                    if (value === undefined) delete at[field];
                    else at[field] = value;
                }
                return null;
            },
        },
        username: async () => 'Me',
        range: async () => state.range,
        nameStylesOf: async () => ({ styles: {}, things: {} }),
    };
    const { feature } = personasFeature(ports);
    const context: ActionContext = {
        user,
        session: 's',
        actsFor: 's',
        device: null,
        chat: { tree: '1' },
        upload: null,
    };
    const view = () => feature.views['personas']!(context) as Promise<PersonasView>;
    const inUse = () => feature.views['personas.inUse']!(context) as Promise<InUseView>;
    const act = (type: string, payload: unknown, upload: ActionContext['upload'] = null): Promise<ActionResult> =>
        feature.actions[type]!({ ...context, upload }, payload);
    return { state, view, inUse, act };
}

const ANN = recordOf('Ann', { description: 'Ann is {{user}}.' });
const BEA = recordOf('Bea');
const changed = { changed: ['personas', 'personas.inUse', 'personas.known'] };
const image = { path: '/tmp/x', name: 'x.png', type: 'image/png', size: 1 };

test('lists the personas sorted, with the one the range resolves in use', async () => {
    const w = world({ 'b.png': BEA, 'a.png': ANN }, { user: 'a.png', chat: 'b.png' });
    const shown = await w.view();
    expect(shown.personas.map((p) => p.name.text)).toEqual(['Ann', 'Bea']);
    expect(shown.inUse).toEqual({ avatar: 'a.png', missing: false, level: 'user', atTop: true });
    expect(await w.inUse()).toEqual({ avatar: 'b.png', name: 'Bea' });
});

test('keeps the sort order and tile size as settings at the top of the range', async () => {
    const w = world({ 'b.png': BEA, 'a.png': ANN });
    expect((await w.view()).options).toEqual({ sortOrder: 'az', tileSize: null });
    expect(await w.act('personas.options', { sortOrder: 'za', tileSize: 120 })).toEqual({ changed: ['personas'] });
    expect(w.state.options['user']).toEqual({ sortOrder: 'za', tileSize: 120 });
    const shown = await w.view();
    expect(shown.personas.map((p) => p.name.text)).toEqual(['Bea', 'Ann']);
    expect(shown.options).toEqual({ sortOrder: 'za', tileSize: 120 });
    await w.act('personas.options', { tileSize: null });
    expect(w.state.options['user']).toEqual({ sortOrder: 'za' });
    w.state.range = { from: 'default', to: 'default' };
    expect(await w.act('personas.options', { sortOrder: 'az' })).toMatchObject({ rejected: expect.any(String) });
});

test('shows the persona opened, else the one in use; a persona made is opened', async () => {
    const w = world({ 'a.png': ANN, 'b.png': BEA }, { user: 'a.png' });
    expect((await w.view()).open).toBe('a.png');
    await w.act('personas.view', { open: 'b.png' });
    expect(await w.view()).toMatchObject({ open: 'b.png', inUse: { avatar: 'a.png' } });
    await w.act('personas.delete', { avatar: 'b.png' });
    expect((await w.view()).open).toBe('a.png');
    await w.act('personas.create', { name: 'Cy', title: '' });
    expect((await w.view()).open).toBe('new1.png');
    await w.act('personas.view', { open: null });
    expect((await w.view()).open).toBe('a.png');
});

test("previews each persona's description with its names filled in as that persona", async () => {
    const w = world({ 'a.png': ANN });
    expect((await w.view()).personas[0]).toMatchObject({ description: 'Ann is {{user}}.', preview: 'Ann is a.png.' });
});

test('states a pick at the top of the range, and takes it back there', async () => {
    const w = world({ 'a.png': ANN, 'b.png': BEA }, { user: 'a.png' });
    w.state.range = { from: 'default', to: 'chat' };
    expect(await w.act('personas.use', { avatar: 'b.png' })).toEqual(changed);
    expect(w.state.levels).toEqual({ user: 'a.png', chat: 'b.png' });
    expect((await w.view()).inUse).toMatchObject({ avatar: 'b.png', level: 'chat', atTop: true });
    expect(await w.act('personas.unset', {})).toEqual(changed);
    expect((await w.view()).inUse).toMatchObject({ avatar: 'a.png', level: 'user', atTop: false });
});

test('refuses a pick of a persona that is gone, or at the defaults', async () => {
    const w = world({ 'a.png': ANN });
    expect(await w.act('personas.use', { avatar: 'gone.png' })).toMatchObject({ rejected: expect.any(String) });
    w.state.range = { from: 'default', to: 'default' };
    expect(await w.act('personas.use', { avatar: 'a.png' })).toMatchObject({ rejected: expect.any(String) });
});

test('says when the persona the levels name is gone, and names the user then', async () => {
    const w = world({ 'a.png': ANN }, { user: 'gone.png' });
    expect((await w.view()).inUse).toMatchObject({ avatar: 'gone.png', missing: true });
    expect(await w.inUse()).toEqual({ avatar: 'gone.png', name: 'Me' });
});

test('creates, uploads, edits, duplicates and deletes personas', async () => {
    const w = world({ 'a.png': ANN });
    await w.act('personas.create', { name: 'Cy', title: 'the third' });
    expect(w.state.personas['new1.png']).toMatchObject({ name: 'Cy', title: 'the third' });
    await w.act('personas.upload', { name: 'Di', description: 'd' }, image);
    expect(w.state.personas['new2.png']).toMatchObject({ name: 'Di', description: 'd' });
    expect(await w.act('personas.upload', { name: 'Ed' })).toMatchObject({ rejected: expect.any(String) });
    await w.act('personas.edit', { avatar: 'a.png', fields: { position: 4, depth: 3 } });
    expect(w.state.personas['a.png']).toEqual({ ...ANN, position: 4, depth: 3 });
    await w.act('personas.duplicate', { avatar: 'a.png' });
    expect(w.state.personas['new3.png']).toEqual(w.state.personas['a.png']);
    await w.act('personas.delete', { avatar: 'a.png' });
    expect(w.state.personas['a.png']).toBeUndefined();
    expect(w.state.images['a.png']).toBeUndefined();
});

test('names an image of the user’s, making it a persona if it isn’t one', async () => {
    const w = world({ 'a.png': ANN });
    w.state.images['user-default.png'] = { url: 'u', thumbnail: 'u', crop: null };
    await w.act('personas.name', { avatar: 'user-default.png', name: 'Me' });
    expect(w.state.personas['user-default.png']).toEqual(recordOf('Me'));
    await w.act('personas.name', { avatar: 'a.png', name: 'Anna' });
    expect(w.state.personas['a.png']).toEqual({ ...ANN, name: 'Anna' });
    expect(await w.act('personas.name', { avatar: 'gone.png', name: 'X' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('makes a persona from a character, over the one made from it before', async () => {
    const w = world({ 'Bob (Persona).png': recordOf('Bob', { title: 'kept', description: 'old' }) });
    await w.act('personas.fromCharacter', { character: 'Bob.png', description: 'new' });
    expect(w.state.personas['Bob (Persona).png']).toMatchObject({ name: 'Bob', title: '', description: 'new' });
    expect(await w.act('personas.fromCharacter', { character: 'Gone.png', description: '' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('backs up in upstream’s format and restores what isn’t here', async () => {
    const w = world({ 'a.png': ANN }, { user: 'a.png', chat: 'a.png' });
    const done = await w.act('personas.backup', {});
    const backup = JSON.parse((done.outcome as Backup).json) as Record<string, unknown>;
    expect(backup).toEqual({
        personas: { 'a.png': 'Ann' },
        persona_descriptions: { 'a.png': { ...ANN, name: undefined, connections: [] } },
        default_persona: 'a.png',
    });

    const other = world({ 'a.png': BEA });
    const restored = await other.act('personas.restore', {
        backup: { ...backup, personas: { 'a.png': 'Ann', 'b.png': 'Bea' }, default_persona: 'b.png' },
    });
    expect(restored).toMatchObject({ ...changed, outcome: { skipped: ['Ann'] } });
    expect(other.state.personas['a.png']).toEqual(BEA);
    expect(other.state.personas['b.png']).toMatchObject({ name: 'Bea' });
    expect(other.state.images['b.png']).toBeDefined();
    expect(other.state.levels['user']).toBe('b.png');
    expect(await other.act('personas.restore', { backup: { nope: 1 } })).toMatchObject({
        rejected: expect.any(String),
    });
});
