import type { Backup, InUseView, Persona, PersonasView, SortOrder } from './protocol.ts';
import { expect, test } from 'vite-plus/test';
import { personasFeature } from './server.ts';
import type { Ports, Range } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };

const LEVELS = ['default', 'user', 'character', 'here', 'tab'];

// Fake ports over characters by id and the `persona` setting by level; the narrowest level in the range wins.
function world(characters: Record<string, string>, levels: Record<string, string> = {}) {
    const state = {
        levels: { ...levels },
        range: { from: 'default', to: 'user' } as Range,
        sortOrder: 'az' as SortOrder,
        changes: [] as [string, object][],
    };
    const ports: Ports = {
        inUse: {
            read: async (_context, range) => {
                const { from, to } = range ?? { from: 'default', to: 'tab' };
                const level = LEVELS.slice(LEVELS.indexOf(from), LEVELS.indexOf(to) + 1).findLast(
                    (each) => state.levels[each] !== undefined,
                );
                return level === undefined
                    ? { character: null, level: null }
                    : { character: state.levels[level] ?? null, level };
            },
            play: (context, range, character) => ports.inUse.write(context, range, character),
            write: async (_context, range, character) => {
                if (character === undefined) delete state.levels[range.to];
                else state.levels[range.to] = character;
                return null;
            },
        },
        nameOf: async (_user, character) => characters[character] ?? null,
        change: async (_context, character, change) => {
            state.changes.push([character, change]);
            return true;
        },
        place: async (_context, character, place) => {
            state.changes.push([character, place]);
            return null;
        },
        make: async (_user, name, picture) => {
            if (picture?.name === 'broken.png') return { refused: 'broken' };
            characters['7'] = name;
            return '7';
        },
        tokens: async (_user, _tab, character) => characters[character]?.length ?? null,
        list: async () => Object.values(characters).map((name) => ({ name }) as Persona),
        sortOrder: async () => state.sortOrder,
        username: async () => 'Me',
        range: async () => state.range,
        backup: async (_user, played) => ({ personas: characters, default_persona: played }),
        restore: async (_user, backup) =>
            backup === 'a backup' ? { made: ['3'], skipped: ['Ann'], warnings: [], played: '3' } : null,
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
    const inUse = () => feature.views['personas.inUse']!(context) as Promise<InUseView>;
    const act = (type: string, payload: unknown, picture?: string): Promise<ActionResult> => {
        const upload = picture === undefined ? null : { path: picture, name: picture, type: 'image/png', size: 1 };
        return feature.actions[type]!({ ...context, upload }, payload);
    };
    const names = async () => {
        const { personas } = (await feature.views['personas']!(context)) as PersonasView;
        return personas.map(({ name }) => name);
    };
    return { state, inUse, names, act };
}

const PEOPLE = { '1': 'Ann', '2': 'Bea' };
const changed = { changed: ['personas.inUse'] };

test('states whom the user plays at the top of the range, and takes it back there', async () => {
    const w = world(PEOPLE, { user: '1' });
    expect(await w.inUse()).toEqual({ character: '1', name: 'Ann', missing: false, level: 'user', atTop: true });
    w.state.range = { from: 'default', to: 'here' };
    expect(await w.act('personas.use', { character: '2' })).toEqual(changed);
    expect(w.state.levels).toEqual({ user: '1', here: '2' });
    expect(await w.inUse()).toMatchObject({ character: '2', name: 'Bea', level: 'here', atTop: true });
    expect(await w.act('personas.unset', {})).toEqual(changed);
    expect(await w.inUse()).toMatchObject({ character: '1', level: 'user', atTop: false });
});

test('lists the personas in the order set', async () => {
    const w = world(PEOPLE);
    expect(await w.names()).toEqual(['Ann', 'Bea']);
    w.state.sortOrder = 'za';
    expect(await w.names()).toEqual(['Bea', 'Ann']);
});

test('refuses to play a character that is gone, and to change the defaults', async () => {
    const w = world(PEOPLE);
    expect(await w.act('personas.use', { character: '9' })).toMatchObject({ rejected: expect.any(String) });
    w.state.range = { from: 'default', to: 'default' };
    expect(await w.act('personas.use', { character: '1' })).toMatchObject({ rejected: expect.any(String) });
    expect(w.state.levels).toEqual({});
});

test('gives the user’s own name when they play nobody, or a character that is gone', async () => {
    expect(await world(PEOPLE).inUse()).toMatchObject({ character: null, name: 'Me', missing: false });
    expect(await world(PEOPLE, { user: '9' }).inUse()).toMatchObject({ character: '9', name: 'Me', missing: true });
});

test('changes only what is given, on the card and where its description goes', async () => {
    const w = world(PEOPLE);
    await w.act('personas.change', { character: '1', title: 'a cat' });
    await w.act('personas.change', { character: '1', position: 'chat', depth: 3 });
    expect(w.state.changes).toEqual([
        ['1', { title: 'a cat' }],
        ['1', { position: 'chat', depth: 3 }],
    ]);
    expect(await w.act('personas.change', { character: '9', title: 'x' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('names the user by whom they play, else by a persona made for it', async () => {
    const w = world({ ...PEOPLE }, { user: '1' });
    await w.act('personas.nameUser', { name: 'Anna' });
    expect(w.state.changes).toEqual([['1', { name: 'Anna' }]]);
    const nobody = world({ ...PEOPLE });
    await nobody.act('personas.nameUser', { name: 'Anna' });
    expect(await nobody.inUse()).toMatchObject({ character: '7', name: 'Anna', level: 'user' });
});

test('backs up with whom the user plays by default, and plays the restored one', async () => {
    const w = world(PEOPLE, { user: '1', here: '2' });
    const backup = JSON.parse(((await w.act('personas.backup', {})).outcome as Backup).json) as object;
    expect(backup).toEqual({ personas: PEOPLE, default_persona: '1' });
    expect(await w.act('personas.restore', { backup: 'a backup' })).toEqual({
        ...changed,
        outcome: { made: ['3'], skipped: ['Ann'], warnings: [] },
    });
    expect(w.state.levels['user']).toBe('3');
    expect(await w.act('personas.restore', { backup: 'something else' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('a new persona is made with its picture, or not at all if that can’t be read', async () => {
    const w = world(PEOPLE);
    expect(await w.act('personas.create', { name: 'Cy' }, 'broken.png')).toEqual({ rejected: 'broken' });
    expect(await w.names()).toEqual(['Ann', 'Bea']);
    expect(await w.act('personas.create', { name: 'Cy' }, 'cy.png')).toMatchObject({ outcome: { character: '7' } });
    expect(await w.names()).toEqual(['Ann', 'Bea', 'Cy']);
});
