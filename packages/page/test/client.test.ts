import * as v from 'valibot';
import { createMemo, createRoot, flush } from 'solid-js';
import { REF, rootKey } from '@st/protocol';
import type { ActionAnswer, ViewPush } from '@st/protocol';
import { createUi, defineFeature, entity, patch } from '@st/server-ui';
import type { Connection, User } from '@st/server-ui';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { createWindow } from '../src/client.ts';

// Client against real server views: a window's store must equal what each view reads, however the change was pushed.

const alice: User = { handle: 'alice', directories: { root: '/users/alice' } };
type Item = { id: string; text: string };
// Backing data of the test feature.
const stored = {
    items: [] as Item[],
    note: '',
    pages: [] as string[],
    release: () => {},
    held: Promise.resolve(),
    sessions: 0,
    random: (): unknown => null,
};
const item = (each: Item) => entity(`item:${each.id}`, { ...each });

const ui = createUi(
    [
        defineFeature({
            schemas: { 'note.set': v.object({ note: v.string() }), 'pages.more': v.object({}) },
            views: {
                list: async () => ({ items: stored.items.map(item), note: stored.note }),
                random: async () => stored.random(),
                first: async () => ({ first: stored.items[0] ? item(stored.items[0]) : null }),
                pages: async function* () {
                    yield { pages: { 0: stored.pages[0] ?? null } };
                    await stored.held;
                    for (let at = 1; at < stored.pages.length; at++) yield patch({ pages: { [at]: stored.pages[at] } });
                },
            },
            actions: {
                'note.set': async (_context, payload) => {
                    stored.note = payload.note;
                    return { changed: ['list'] };
                },
                'pages.more': async () => ({ changed: ['pages'] }),
            },
        }),
    ],
    { userOf: () => alice, chatOf: async () => null },
);
const sent: { session: string; type: string; payload: unknown }[] = [];
beforeEach(() => {
    stored.items = [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
    ];
    stored.note = '';
    stored.pages = [];
    sent.length = 0;
});
const connections: { close(): void }[] = [];
afterEach(() => {
    for (const connection of connections.splice(0)) connection.close();
});
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));

const newSession = () => `00000000-0000-4000-9000-${String(++stored.sessions).padStart(12, '0')}`;

// Window with a connected stream; pushes for which `lose` returns true are dropped.
async function connected(home = newSession(), lose: (push: ViewPush) => boolean = () => false) {
    let current: Connection | null = null;
    const page = createWindow({
        act(session, type, payload) {
            sent.push({ session, type, payload });
            return current!.act({ session, type, payload });
        },
        home: () => home,
    });
    const pushes: ViewPush[] = [];
    const connect = async () => {
        const push = (each: ViewPush) => {
            pushes.push(each);
            if (!lose(each)) page.receive(each);
        };
        const connection = ui.connect(alice, home, null, { push });
        current = connection;
        connections.push(connection);
        connection.attach(home);
        await page.reconnected();
        return connection;
    };
    return { page, pushes, home, connect, connection: await connect() };
}

test("shows each view's value, an entity two views reach being one object", async () => {
    const { page } = await connected();
    const list = createRoot(() => page.home.view<{ items: Item[]; note: string }>('list'));
    const first = createRoot(() => page.home.view<{ first: Item | null }>('first'));
    await settled();
    expect(list()).toEqual({ items: stored.items, note: '' });
    expect(first()).toEqual({ first: stored.items[0] });
    expect(list()!.items[0]).toBe(first()!.first);
    const row = list()!.items[1];
    stored.items = [{ id: 'c', text: 'C' }, { id: 'a', text: 'A2' }, stored.items[1]!];
    ui.storeChanged(alice, null);
    expect((await page.home.send('note.set', { note: 'n' })).ok).toBe(true);
    expect(list()).toEqual({
        items: [
            { id: 'c', text: 'C' },
            { id: 'a', text: 'A2' },
            { id: 'b', text: 'B' },
        ],
        note: 'n',
    });
    expect(list()!.items[2]).toBe(row);
});

test('follows a list as it is edited by key, and lets go of what no view reaches', async () => {
    const { page, pushes } = await connected();
    const list = createRoot(() => page.home.view<{ items: Item[] }>('list'));
    await settled();
    stored.items = [stored.items[1]!];
    ui.changed(alice, ['list']);
    await settled();
    expect(list()!.items).toEqual([{ id: 'b', text: 'B' }]);
    expect(pushes.at(-1)).toMatchObject({ drop: ['item:a'] });
});

test('merges the later parts of a view read in parts', async () => {
    const { page } = await connected();
    stored.pages = ['zero', 'one', 'two'];
    stored.held = new Promise((resolve) => (stored.release = () => resolve()));
    const view = createRoot(() => page.home.view<{ pages: Record<string, string | null> }>('pages'));
    await settled();
    expect(view()).toEqual({ pages: { 0: 'zero' } });
    stored.release();
    await settled();
    expect(view()).toEqual({ pages: { 0: 'zero', 1: 'one', 2: 'two' } });
});

test('a text that grows is sent as what was added, and whole when it changed in any other way', async () => {
    const { page, pushes } = await connected();
    const view = createRoot(() => page.home.view<{ text: string }>('random'));
    const show = async (text: string) => {
        stored.random = () => ({ text });
        pushes.length = 0;
        ui.changed(alice, ['random']);
        await settled();
        expect(view()).toEqual({ text });
        return JSON.stringify(pushes).length;
    };
    const long = 'The rain had not let up since noon. '.repeat(40);
    const whole = await show(long);
    expect(await show(`${long}Then it did. `)).toBeLessThan(whole / 3);
    expect(await show(`${long}Then it did. \u{1f327}`)).toBeLessThan(whole / 3);
    expect(await show(`It ${long}`)).toBeGreaterThan(whole);
    await show('');
});

test('a reconnected window is sent only what changed while it was away', async () => {
    const { page, pushes, connect, connection } = await connected();
    const list = createRoot(() => page.home.view<{ items: Item[]; note: string }>('list'));
    await settled();
    connection.close();
    pushes.length = 0;
    stored.note = 'away';
    await connect();
    expect(pushes.flatMap((push) => push.entities.map((change) => change.k))).toEqual([
        rootKey(sent[0]!.session, 'list'),
    ]);
    expect(list()).toEqual({ items: stored.items, note: 'away' });
});

test('a window that missed a push tells the server what it holds and is brought up to date', async () => {
    let losing = false;
    const { page } = await connected(newSession(), () => losing);
    const list = createRoot(() => page.home.view<{ items: Item[]; note: string }>('list'));
    await settled();
    losing = true;
    stored.items = [{ id: 'a', text: 'lost' }];
    ui.changed(alice, ['list']);
    await settled();
    losing = false;
    await page.home.send('note.set', { note: 'later' });
    await settled();
    expect(sent.filter((each) => each.type === 'window.sync')).toHaveLength(2);
    expect(list()).toEqual({ items: [{ id: 'a', text: 'lost' }], note: 'later' });
});

test("a view's version is reactive, and a following client shows the session it follows", async () => {
    const { page, home } = await connected();
    let session = home;
    const follower = page.follow(
        () => session,
        () => null,
    );
    const view = createRoot(() => follower.view<{ note: string }>('list'));
    const version = createRoot(() => createMemo(() => follower.version('list')));
    await settled();
    flush();
    expect(version()).toBeGreaterThan(0);
    expect(view()).toMatchObject({ note: '' });
    session = newSession();
    void follower.sessionMoved();
    flush();
    expect(view()).toBeUndefined();
    expect(sent.at(-1)!.payload).toEqual({ key: 'list' });
});

test('an entity ref inside a value resolves to the entity', async () => {
    const page = createWindow({ act: async () => ({ ok: true, at: null }), home: () => 'h' });
    const view = createRoot(() => page.home.view<{ deep: { one: Item }[] }>('v'));
    page.receive({
        type: 'views',
        conn: 'c',
        seq: 1,
        entities: [
            { k: 'item:a', h: 'x', v: { id: 'a', text: 'A' } },
            {
                k: rootKey('h', 'v'),
                h: 'y',
                v: { value: { deep: [{ one: { [REF]: 'item:a' } }] } },
            },
        ],
        drop: [],
        read: { [rootKey('h', 'v')]: 1 },
    });
    expect(view()).toEqual({ deep: [{ one: { id: 'a', text: 'A' } }] });
});

// A client whose actions the test answers.
function held() {
    const asked: { payload: unknown; answer: (answer: ActionAnswer) => void }[] = [];
    const act = (_session: string, _type: string, payload: unknown) =>
        new Promise<ActionAnswer>((answer) => asked.push({ payload, answer }));
    return { client: createWindow({ act, home: () => 'session' }).home, asked };
}
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

test('writes with one request in flight per key, sending only the newest value after it answers', async () => {
    const { client, asked } = held();
    client.write('box.write', 'box', 'a');
    client.write('box.write', 'box', 'ab');
    client.write('box.write', 'box', 'abc');
    client.write('note.write', 'note', 'n');
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a', 'n']);
    asked[0]?.answer({ ok: true, at: null });
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a', 'n', 'abc']);
    asked[1]?.answer({ ok: true, at: null });
    asked[2]?.answer({ ok: true, at: null });
    await turn();
    client.write('box.write', 'box', 'abc');
    await turn();
    expect(asked).toHaveLength(3);
    expect(await client.flush()).toBe(true);
});

test('sends nothing more when the newest value is the one in flight', async () => {
    const { client, asked } = held();
    client.write('box.write', 'box', 'a');
    client.write('box.write', 'box', 'ab');
    client.write('box.write', 'box', 'a');
    await turn();
    asked[0]?.answer({ ok: true, at: null });
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a']);
});

test('flushes once the newest value is answered, sending again one the server did not take', async () => {
    const { client, asked } = held();
    client.write('box.write', 'box', 'a');
    client.write('box.write', 'box', 'ab');
    let flushed: boolean | null = null;
    void client.flush().then((taken) => {
        flushed = taken;
    });
    await turn();
    asked[0]?.answer({ ok: true, at: null });
    await turn();
    expect(flushed).toBe(null);
    asked[1]?.answer({ ok: false, error: 'busy', at: null });
    await turn();
    expect(asked.map((a) => a.payload)).toEqual(['a', 'ab', 'ab']);
    asked[2]?.answer({ ok: true, at: null });
    await turn();
    expect(flushed).toBe(true);
});

// Seeded LCG so failures are reproducible.
const generator = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
};

test.each([7, 11, 23])(
    'shows what the server reads through any run of changes, never syncing again (seed %i)',
    async (seed) => {
        const random = generator(seed);
        const pick = <T>(of: T[]): T => of[Math.floor(random() * of.length)]!;
        const leaf = (): unknown => pick([1, 'a', null, true, [1, 2], { x: pick([1, 2]) }, ['p', { q: 1 }]]);
        type State = { entities: Record<string, Record<string, unknown>>; value: unknown };
        const ids = ['e1', 'e2', 'e3', 'e4', 'e5'];
        // Entity fields contain no refs, so there are no cycles.
        const shape = (depth: number, refs = true): unknown => {
            const kind = random();
            if (depth > 2 || kind < 0.3 || (!refs && kind < 0.6)) return leaf();
            if (kind < 0.5) return ids.filter(() => random() < 0.6).map((id) => ({ ref: id }));
            if (kind < 0.6) return { deep: [{ ref: pick(ids) }, 3] };
            return Object.fromEntries(
                ['a', 'b', 'c'].filter(() => random() < 0.7).map((name) => [name, shape(depth + 1, refs)]),
            );
        };
        const fresh = (): State => ({
            entities: Object.fromEntries(ids.map((id) => [id, { id, text: leaf(), more: shape(1, false) }])),
            value: shape(0),
        });
        // Replaces refs with entities. `mark` true: the server's form; false: what the page should show.
        const resolved = (state: State, value: unknown, mark: boolean): unknown => {
            if (Array.isArray(value)) return value.map((each) => resolved(state, each, mark));
            if (value === null || typeof value !== 'object') return value;
            const ref = (value as { ref?: string }).ref;
            if (typeof ref === 'string') {
                const fields = resolved(state, state.entities[ref], mark) as object;
                return mark ? entity(`random:${ref}`, fields) : fields;
            }
            return Object.fromEntries(
                Object.entries(value).map(([name, field]) => [name, resolved(state, field, mark)]),
            );
        };
        let state = fresh();
        stored.random = () => resolved(state, state.value, true);
        const { page } = await connected();
        const view = createRoot(() => page.home.view<unknown>('random'));
        await settled();
        for (let step = 0; step < 100; step++) {
            const change = random();
            if (change < 0.4) state = { ...state, value: shape(0) };
            else if (change < 0.8) {
                const id = pick(ids);
                state.entities[id] = {
                    id,
                    text: leaf(),
                    more: random() < 0.5 ? state.entities[id]!['more'] : shape(1, false),
                };
            } else state = fresh();
            ui.changed(alice, ['random']);
            await settled();
            expect(JSON.parse(JSON.stringify(view() ?? null))).toEqual(resolved(state, state.value, false));
        }
        expect(sent.filter((each) => each.type === 'window.sync')).toHaveLength(1);
    },
);
