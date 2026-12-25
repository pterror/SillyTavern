import { createRoot } from 'solid-js';
import type { EntityChange, ViewPush } from '@st/protocol';
import { contextKey, createUi, defineFeature, kept, keptWhole, patch } from '@st/server-ui';
import type { Connection, User } from '@st/server-ui';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { createWindow } from '../src/client.ts';
import type { DeviceStorage, KeptEntity } from '../src/device-storage.ts';

// Kept entities, from the server's views to a device and back: whatever a device has isn't sent to it, and what it shows
// is always what the server reads.

const alice: User = { handle: 'alice', directories: { root: '/users/alice' } };

type Book = { book: string; more: boolean; chapters: { lines: Line[] }[]; end: Line[] };
type Line = { id: string; text: string };

const data = {
    book: 'one',
    chapters: [] as string[][],
    end: [] as string[],
    texts: {} as Record<string, string>,
    read: [] as string[],
    parts: false,
    release: () => {},
    gate: Promise.resolve(),
    sessions: 0,
};
const line = (id: string) =>
    kept(`line:${id}`, contextKey(data.texts[id]), () => {
        data.read.push(id);
        return { id, text: data.texts[id] };
    });
const chapter = (ids: string[]) =>
    keptWhole(`chapter:${ids.at(-1)}`, contextKey(ids.map((id) => [id, data.texts[id]])), () => ({
        lines: ids.map(line),
    }));

const ui = createUi(
    [
        defineFeature({
            schemas: {},
            views: {
                book: async function* () {
                    const { book, chapters, end } = data;
                    if (data.parts) {
                        yield { book, more: true, chapters: chapters.slice(-1).map(chapter), end: end.map(line) };
                        await data.gate;
                    }
                    const rest = { book, more: false, chapters: chapters.map(chapter), end: end.map(line) };
                    yield data.parts ? patch(rest) : rest;
                },
            },
            actions: {},
        }),
    ],
    { userOf: () => alice, chatOf: async () => null },
);

beforeEach(() => {
    Object.assign(data, { book: 'one', parts: false, read: [], gate: Promise.resolve() });
    data.chapters = [
        ['a', 'b'],
        ['c', 'd'],
    ];
    data.end = ['e'];
    data.texts = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, `text of ${id}`]));
});
const connections: Connection[] = [];
afterEach(() => {
    for (const connection of connections.splice(0)) connection.close();
});
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
const changed = async () => {
    ui.changed(alice, ['book']);
    await settled();
};
const shownOf = () => {
    const lines = (ids: string[]) => ids.map((id) => ({ id, text: data.texts[id] }));
    return {
        book: data.book,
        more: false,
        chapters: data.chapters.map((ids) => ({ lines: lines(ids) })),
        end: lines(data.end),
    };
};
const newSession = () => `00000000-0000-4000-9000-${String(++data.sessions).padStart(12, '0')}`;

function deviceInMemory() {
    const groups = new Map<string, { entities: Map<string, KeptEntity>; views: Record<string, unknown> }>();
    let mark = '';
    const copied = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    const storage: DeviceStorage = {
        async read(group) {
            const found = groups.get(group);
            return found ? copied({ entities: [...found.entities.values()], views: found.views }) : null;
        },
        write(group, entities, views) {
            const into = groups.get(group) ?? { entities: new Map<string, KeptEntity>(), views: {} };
            groups.set(group, into);
            for (const entity of entities) into.entities.set(entity.key, copied(entity));
            Object.assign(into.views, copied(views));
        },
        async keepSince(given) {
            if (given === mark) return false;
            mark = given;
            groups.clear();
            return true;
        },
    };
    return { storage, groups };
}

const stateOf = (book: string) => (value: Book) => (value.book !== book ? 'other' : value.more ? 'part' : 'whole');

// A page as it is after a reload: a new window over the same device.
async function page(device?: DeviceStorage) {
    const home = newSession();
    let current: Connection | null = null;
    const window = createWindow({
        act: (session, type, payload) => current!.act({ session, type, payload }),
        home: () => home,
        device,
    });
    const pushes: ViewPush[] = [];
    const connect = async () => {
        const push = (each: ViewPush) => {
            // As over the wire, so that nothing is shared with the server.
            const got = JSON.parse(JSON.stringify(each)) as ViewPush;
            pushes.push(got);
            window.receive(got);
        };
        const connection = ui.connect(alice, home, null, { push });
        current = connection;
        connections.push(connection);
        connection.attach(home);
        await window.reconnected();
        return connection;
    };
    const connection = await connect();
    const open = (book = 'one') => createRoot(() => window.home.keptView<Book>('book', book, stateOf(book)));
    const sentOf = (kind: string) =>
        pushes
            .flatMap(({ entities }) =>
                entities.filter((change): change is Extract<EntityChange, { v: unknown }> => 'v' in change),
            )
            .flatMap(({ k }) => (k.startsWith(`${kind}:`) ? [k.slice(kind.length + 1)] : []));
    return { window, pushes, connect, connection, open, sentOf };
}

test('under another mark the device drops what it had, but keeps what is shown', async () => {
    const { storage, groups } = deviceInMemory();
    const { window, open } = await page(storage);
    await window.keepSince('first');
    open('two');
    data.book = 'two';
    await changed();
    open('one');
    data.book = 'one';
    await changed();
    await window.keepSince('first');
    expect([...groups.keys()].sort()).toEqual(['one', 'two']);
    await window.keepSince('second');
    expect([...groups.keys()]).toEqual(['one']);
    expect(groups.get('one')!.entities.size).toBe(7);
});

test('a kept entity is read only when the page lacks it, and only what changed is sent', async () => {
    const { open, sentOf, pushes } = await page();
    const { now } = open();
    await settled();
    expect(now()).toEqual(shownOf());
    expect(sentOf('line').sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    const again = async (change: () => void) => {
        data.read = [];
        pushes.length = 0;
        change();
        await changed();
        expect(now()).toEqual(shownOf());
        return { lines: sentOf('line'), chapters: sentOf('chapter') };
    };
    expect(await again(() => (data.texts['a'] = 'another'))).toEqual({ lines: ['a'], chapters: [] });
    expect(data.read).toEqual(['a']);
    expect(await again(() => data.end.push('b'))).toEqual({ lines: [], chapters: [] });
    expect(await again(() => (data.chapters[0] = ['b']))).toEqual({ lines: [], chapters: ['b'] });
    expect(await again(() => data.chapters.splice(0, 1))).toEqual({ lines: [], chapters: [] });
});

test('what a page no longer shows is not sent again, unless it changed meanwhile', async () => {
    const { open, sentOf, pushes } = await page();
    const { now } = open();
    await settled();
    const chapters = data.chapters;
    data.chapters = [];
    await changed();
    pushes.length = 0;
    data.chapters = chapters;
    await changed();
    expect(now()).toEqual(shownOf());
    expect([...sentOf('line'), ...sentOf('chapter')]).toEqual([]);

    // Changed where another view shows it, and back again: the chapter's hash is as it was.
    data.chapters = [];
    data.end = ['a'];
    const was = data.texts['a']!;
    data.texts['a'] = 'changed';
    await changed();
    data.end = [];
    await changed();
    data.texts['a'] = was;
    data.chapters = chapters;
    await changed();
    expect(now()).toEqual(shownOf());
});

// It tells of a chapter by one hash, so the server can't say which of its lines the page has.
test('a page on a new connection gets only chapters that changed, whole', async () => {
    const { open, sentOf, pushes, connect, connection } = await page();
    const { now } = open();
    await settled();
    connection.close();
    data.texts['c'] = 'changed while away';
    pushes.length = 0;
    await connect();
    expect(now()).toEqual(shownOf());
    expect(sentOf('line').sort()).toEqual(['c', 'd']);
});

test('losing the connection halfway costs only what had not come yet', async () => {
    data.parts = true;
    data.gate = new Promise((resolve) => (data.release = resolve));
    const { open, sentOf, pushes, connect, connection } = await page();
    const { now } = open();
    await settled();
    expect(sentOf('line').sort()).toEqual(['c', 'd', 'e']);
    connection.close();
    data.release();
    pushes.length = 0;
    await connect();
    await settled();
    expect(now()).toEqual(shownOf());
    expect(sentOf('line').sort()).toEqual(['a', 'b']);
});

test('a reloaded page shows what the device kept at once, and gets only the rest', async () => {
    const { storage } = deviceInMemory();
    const first = await page(storage);
    first.open();
    await settled();
    first.connection.close();

    const before = shownOf();
    data.texts['b'] = 'changed while away';
    data.end.push('f');
    data.texts['f'] = 'new';
    data.parts = true;
    data.gate = new Promise((resolve) => (data.release = resolve));
    const second = await page(storage);
    const view = second.open();
    await settled();
    expect(view.before()).toEqual(before);
    expect(view.now()).toMatchObject({ more: true });
    data.release();
    await settled();
    expect(view.now()).toEqual(shownOf());
    expect(view.before()).toEqual(shownOf());
    expect(second.sentOf('line').sort()).toEqual(['a', 'b', 'f']);
});

test('a device keeps a part it got, and nothing of another group', async () => {
    const { storage, groups } = deviceInMemory();
    data.parts = true;
    data.gate = new Promise((resolve) => (data.release = resolve));
    const first = await page(storage);
    first.open();
    first.open('two');
    await settled();
    expect([...groups.keys()]).toEqual(['one']);
    expect(groups.get('one')!.views).toEqual({});
    first.connection.close();
    data.release();
    const second = await page(storage);
    const view = second.open();
    await settled();
    expect(view.now()).toEqual(shownOf());
    expect(second.sentOf('line').sort()).toEqual(['a', 'b']);
});

test('a chapter whose lines the device has in another version is sent again', async () => {
    const { storage, groups } = deviceInMemory();
    const first = await page(storage);
    first.open();
    await settled();
    first.connection.close();
    const { entities } = groups.get('one')!;
    entities.set('line:a', { ...entities.get('line:a')!, hash: 'other', fields: { id: 'a', text: 'damaged' } });
    entities.delete('line:c');
    const second = await page(storage);
    const view = second.open();
    await settled();
    expect(view.now()).toEqual(shownOf());
    expect(second.sentOf('line').sort()).toEqual(['a', 'c']);
});

// Seeded LCG so failures are reproducible.
const generator = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
};

test.each([3, 5, 8, 13])('shows what the server reads through any run of changes (seed %i)', async (seed) => {
    const random = generator(seed);
    const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
    const ids = Array.from({ length: 14 }, (_, i) => `l${i}`);
    data.texts = Object.fromEntries(ids.map((id) => [id, 'first']));
    const { storage } = deviceInMemory();
    let shown = await page(storage);
    let view = shown.open();
    let shuffled: string[] = [];
    for (let step = 0; step < 60; step++) {
        if (random() < 0.5) data.texts[pick(ids)] = pick(['first', 'second', 'third']);
        if (random() < 0.5) shuffled = ids.filter(() => random() < 0.8);
        // Chapters end at the same lines whatever is around them.
        data.chapters = [];
        let run: string[] = [];
        for (const id of shuffled) {
            run.push(id);
            if (Number(id.slice(1)) % 4 !== 3) continue;
            data.chapters.push(run);
            run = [];
        }
        data.end = run;
        data.parts = random() < 0.5;
        const turn = random();
        if (turn < 0.1) {
            shown.connection.close();
            shown = await page(storage);
            view = shown.open();
        } else if (turn < 0.2) {
            shown.connection.close();
            shown.connection = await shown.connect();
        }
        await changed();
        expect(view.now()).toEqual(shownOf());
    }
});
