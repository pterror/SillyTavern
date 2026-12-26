import { expect, test } from 'vite-plus/test';
import type { ActionContext, User } from '@st/server-ui';
import { data } from '@st/protocol/test-data';
import { FOUND_VIEW, ON_VIEW, VIEW } from './protocol.ts';
import type { FoundView, ManagerView, OnView, Sort, Tag } from './protocol.ts';
import { PAGE_SIZE, tagsFeature } from './server.ts';
import type { Asked, Ports } from './server.ts';

const user: User = { handle: 'u', directories: { root: '/u' } };
const refuse = () => Promise.reject(new Error('not asked for'));

// `looked`: tags one read goes through before it gives up filling its page.
function library(names: string[], { looked = Infinity }: { looked?: number } = {}) {
    let next = 0;
    const tags: Tag[] = [];
    const add = (name: string): Tag => {
        const id = `t${next++}`;
        const made: Tag = { id, name: data(name), thing: id, folder: 'NONE', hidden: false, personal: false };
        tags.push(made);
        return made;
    };
    names.forEach(add);
    const state = { sort: 'manual' as Sort, on: new Map<string, string[]>(), asked: [] as Asked[] };
    const ports: Ports = {
        async page(_user, asked) {
            state.asked.push(asked);
            const [order, from] = (asked.cursor ?? `${asked.sort}:0`).split(':');
            if (order !== asked.sort) return 'moved';
            const found: Tag[] = [];
            let at = Number(from);
            for (const end = at + looked; at < Math.min(end, tags.length) && found.length < asked.limit; at++)
                if (tags[at]!.name.toLowerCase().includes(asked.contains.toLowerCase())) found.push(tags[at]!);
            return { tags: found, next: at < tags.length ? `${asked.sort}:${at}` : null };
        },
        counted: async (_user, given) => given.map((tag) => ({ ...tag, count: 1, approximate: false })),
        byIds: async (_user, ids) => ids.flatMap((id) => tags.find((tag) => tag.id === id) ?? []),
        named: async (_user, name) => tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase()) ?? null,
        on: async (_user, character) =>
            state.on.get(character)?.map((id) => ({
                tag: tags.find((tag) => tag.id === id)!,
                use: { public: true, switched: false },
            })) ?? null,
        create: async (_user, name) => add(name),
        async edit(_user, id, change) {
            const at = tags.findIndex((tag) => tag.id === id);
            if (at < 0) return 'That tag is gone.';
            tags[at] = { ...tags[at]!, ...change };
            return null;
        },
        move: async () => null,
        async assign(_user, character, id) {
            state.on.set(character, [...(state.on.get(character) ?? []), id]);
            return null;
        },
        unassign: refuse,
        use: refuse,
        delete: refuse,
        unused: refuse,
        prune: refuse,
        backup: refuse,
        restore: refuse,
        failedMoves: () => [],
        dismissFailed: () => {},
        sort: {
            read: async () => state.sort,
            async write(_user, sort) {
                state.sort = sort;
            },
        },
        nameStylesOf: async () => ({ styles: {}, things: {} }),
    };
    const { feature } = tagsFeature(ports);
    const context: ActionContext = { user, session: 's', actsFor: 's', device: null, chat: null, upload: null };
    const act = (type: string, payload: unknown) => feature.actions[type]!(context, payload);
    const view = <T>(key: string) => feature.views[key]!(context) as Promise<T>;
    const manager = () => view<ManagerView>(VIEW);
    return { state, act, view, manager };
}

const many = Array.from({ length: 250 }, (_, at) => `tag ${at}`);

test('the manager has a page of tags, and one more for each time it is asked', async () => {
    const { act, manager } = library(many);
    expect(await manager()).toMatchObject({ more: 'yes', rows: { length: PAGE_SIZE } });
    await act('tags.more', {});
    await act('tags.more', {});
    expect(await manager()).toMatchObject({ more: 'no', rows: { length: 250 } });
    await act('tags.search', { search: 'tag 24' });
    expect((await manager()).rows.map((row) => row.name)).toEqual(
        [24, ...Array(10).keys()].map((at) => (at === 24 ? 'tag 24' : `tag 24${at}`)),
    );
});

test('a search that finds nothing for long stops, and goes on when asked', async () => {
    const { act, manager } = library([...many, 'needle'], { looked: 30 });
    await act('tags.search', { search: 'needle' });
    expect(await manager()).toMatchObject({ more: 'far', rows: [] });
    await act('tags.more', {});
    expect(await manager()).toMatchObject({ more: 'no', rows: [{ name: 'needle' }] });
});

test('a tag made or renamed in the tab is listed first until its own place is read', async () => {
    const { act, manager } = library(many);
    const made = await act('tags.create', {});
    expect(made).toMatchObject({ outcome: { id: 't250' } });
    expect((await manager()).own.map((row) => row.id)).toEqual(['t250']);
    await act('tags.edit', { id: 't3', name: 'three' });
    expect((await manager()).own.map((row) => row.id)).toEqual(['t250']);
    await act('tags.edit', { id: 't200', name: 'two hundred' });
    expect((await manager()).own.map((row) => row.id)).toEqual(['t200', 't250']);
    expect(await act('tags.edit', { id: 'gone', name: 'x' })).toMatchObject({ rejected: 'That tag is gone.' });
});

test('moving a tag in another order makes that order the manual one', async () => {
    const { act, state } = library(many);
    await act('tags.sort', { sort: 'alphabetical' });
    await act('tags.move', { id: 't1', anchor: 't2', side: 'after' });
    expect(state.sort).toBe('manual');
});

test('finding leaves out what the character has, and puts a tag of just that name first', async () => {
    const { act, view, state } = library(['red wine', 'red', 'redder']);
    state.on.set('7', ['t0']);
    await act('tags.show', { of: { character: '7' } });
    await act('tags.find', { search: 'red', others: true });
    expect(await view<FoundView>(FOUND_VIEW)).toMatchObject({ exact: true, tags: [{ id: 't1' }, { id: 't2' }] });
    await act('tags.assign', { character: '7', name: 'RED' });
    await act('tags.assign', { character: '7', name: 'blue' });
    expect((await view<OnView>(ON_VIEW))?.tags.map(({ tag }) => tag.id)).toEqual(['t0', 't1', 't3']);
});
