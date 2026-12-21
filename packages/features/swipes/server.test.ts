import type { CountsView, EditsView, ListView, MatchesView, Target } from './protocol.ts';
import { expect, test } from 'vite-plus/test';
import { FIRST_PART, SEARCH_STEP, swipesFeature, itemsOf } from './server.ts';
import type { Swipe, GreetingChange, Listed, Ports } from './server.ts';
import { patchOf } from '@st/server-ui';
import type { ActionContext, ActionResult, User } from '@st/server-ui';

function merged(view: unknown, change: unknown): unknown {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value);
    if (!isRecord(view) || !isRecord(change)) return change;
    const out: Record<string, unknown> = { ...view };
    for (const [key, value] of Object.entries(change)) out[key] = merged(view[key], value);
    return out;
}

const user: User = { handle: 'u', directories: { root: '/u' } };
const tokenizer = { api: 'textgenerationwebui' };

const hash = (text: string) => text.length * 31 + (text.length > 0 ? text.charCodeAt(0) : 0);

const said = (text: string, nodeId: string): Swipe => ({
    id: nodeId,
    nodeId,
    greeting: null,
    text,
    name: 'Cara',
    isUser: false,
    isSystem: false,
    date: null,
});

/** A swipe for greeting `id` of `avatar`'s card; stored as `nodeId`, or unstored if null. */
const greetingAlt = (text: string, avatar: string, id: number, nodeId: string | null = null): Swipe => ({
    ...said(text, nodeId ?? `card:${id}:${avatar}`),
    nodeId,
    greeting: { avatar, id },
});

const cardOf = (
    avatar: string,
    greetings: string[],
    defaultPosition: number | null = 0,
    ids = greetings.map((_, k) => k),
) => ({
    avatar,
    ids,
    greetings,
    defaultPosition,
});

function world(listed: (target: Target) => Listed | null, stored: Record<string, number> = {}) {
    const state = {
        stored: { ...stored },
        counted: [] as string[][],
        ops: [] as [string, GreetingChange][],
        moves: [] as [string, { after: string } | { first: true }][],
        reject: null as string | null,
        same: null as { id: number; position: number } | null,
        hold: null as Promise<void> | null,
        // Greeting texts by `avatar/id`, and each text written, by history change id.
        texts: {} as Record<string, string>,
        history: [] as string[],
    };
    const ports: Ports = {
        list: async (_c, target) => listed(target),
        hash,
        counts: {
            stored: async (_u, _t, texts) => texts.map((text) => state.stored[text] ?? null),
            count: async (_u, _t, texts, each) => {
                state.counted.push(texts);
                for (const [i, text] of texts.entries()) {
                    await state.hold;
                    if (!each(i, text.includes('uncountable') ? null : text.split(' ').length)) return;
                }
            },
        },
        match: (query, texts) =>
            texts.map((text) => {
                const at = text.toLowerCase().indexOf(query.toLowerCase());
                return at < 0 ? null : [at, at + query.length];
            }),
        greeting: async (_u, avatar, op) => {
            if (state.reject !== null) return { ok: false, reason: state.reject };
            if (state.same !== null) return { ok: false, reason: 'Same.', same: state.same };
            state.ops.push([avatar, op]);
            return { ok: true, firstMessage: null, ...(op.op === 'add' ? { id: 7 } : {}) };
        },
        move: async (_c, nodeId, insertAt) => {
            if (state.reject !== null) return { ok: false, reason: state.reject };
            state.moves.push([nodeId, insertAt]);
            return { ok: true };
        },
        editGreeting: async (_c, avatar, id, decide) => {
            const key = `${avatar}/${id}`;
            const current = state.texts[key];
            if (current === undefined) return 'gone';
            const decided = decide(current);
            if ('refused' in decided) return decided;
            const value = String(decided.value);
            if (value === '') return { blank: true };
            if (value === current) return { change: null, previous: null, value };
            const previous = String(state.history.length - 1);
            state.history.push(current, value);
            state.texts[key] = value;
            return { change: String(state.history.length - 1), previous, value };
        },
        greetingAround: async (_u, _a, _i, to, from) => {
            const after = state.history[Number(to)];
            const before = state.history[Number(from) - 1];
            return after === undefined || before === undefined ? null : { before, after };
        },
        baseOf: (text, changes) =>
            changes.reduceRight(
                (base, change) =>
                    base.slice(0, change.from) + change.deleted + base.slice(change.from + change.insert.length),
                text,
            ),
        mergeApart: (base, current, saved) => (base === current ? saved : null),
    };
    const feature = swipesFeature(ports);
    const context: ActionContext = {
        user,
        session: 's',
        actsFor: 's',
        device: null,
        chat: { tree: '1' },
        upload: null,
    };
    const act = (type: string, payload: unknown): Promise<ActionResult> => feature.actions[type]!(context, payload);
    const listParts = async () => {
        const parts: ListView[] = [];
        for await (const part of feature.views['swipes.list']!(context) as AsyncIterable<ListView>) parts.push(part);
        return parts;
    };
    const list = async () => (await listParts()).at(-1)!;
    const parts = (key: string) => (feature.views[key]!(context) as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    const whole = async <T>(key: string): Promise<T> => {
        let value: unknown;
        for await (const part of feature.views[key]!(context) as AsyncIterable<unknown>) {
            const patched = patchOf(part);
            value = patched ? merged(value, patched.value) : part;
        }
        return value as T;
    };
    const counts = () => whole<CountsView>('swipes.counts');
    const matches = () => whole<MatchesView>('swipes.matches');
    const sessionClosed = () => {
        feature.sessionClosed(context.session);
    };
    const edits = () => feature.views['swipes.edits']!(context) as Promise<EditsView>;
    return { state, act, list, listParts, parts, counts, matches, edits, sessionClosed };
}

const swipes = (texts: string[], current = 0): Listed => ({
    swipes: texts.map((text, i) => said(text, `n${i}`)),
    current,
    cards: [],
    addsTo: null,
    firstMessageSwipes: null,
});

test("lists a message's swipes in order with the current one marked", async () => {
    const w = world(() => swipes(['one', 'two', 'three'], 1));
    await w.act('swipes.open', { target: { message: 'n1' }, tokenizer });
    const view = await w.list();
    expect(view.target).toEqual({ message: 'n1' });
    expect(view.items.map((i) => [i.id, i.text, i.card])).toEqual([
        ['n0', 'one', null],
        ['n1', 'two', null],
        ['n2', 'three', null],
    ]);
    expect(view.current).toBe(1);
});

test('sends a long list in parts starting around the current row', async () => {
    const texts = Array.from({ length: 1000 }, (_, i) => `t${i}`);
    const w = world(() => swipes(texts, 600));
    await w.act('swipes.open', { target: { message: 'n600' }, tokenizer });
    const parts = await w.listParts();
    expect(parts.map((p) => p.items.length)).toEqual([FIRST_PART, FIRST_PART * 4, FIRST_PART * 16, 1000]);
    expect(parts.map((p) => p.complete)).toEqual([false, false, false, true]);
    expect(parts.every((p) => p.total === 1000)).toBe(true);
    expect(parts[0]!.items.map((i) => i.index)).toEqual(Array.from({ length: FIRST_PART }, (_, i) => 580 + i));
    for (const [n, part] of parts.slice(1).entries()) {
        const ids = new Set(part.items.map((i) => i.id));
        expect(parts[n]!.items.every((i) => ids.has(i.id))).toBe(true);
    }
    const end = world(() => swipes(texts.slice(0, 200), 199));
    await end.act('swipes.open', { target: { message: 'n199' }, tokenizer });
    expect((await end.listParts())[0]!.items.at(-1)!.index).toBe(199);
    const short = world(() => swipes(['a', 'b']));
    await short.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    expect(await short.listParts()).toHaveLength(1);
});

test('returns empty views and rejects search when nothing is open', async () => {
    const w = world(() => swipes(['one']));
    expect(await w.list()).toEqual({
        target: null,
        items: [],
        total: 0,
        complete: true,
        current: null,
        cards: [],
        addsTo: null,
        chatOpen: false,
    });
    expect(await w.counts()).toEqual({ counts: {} });
    expect(await w.matches()).toEqual({ query: '', matches: null, checked: 0, total: 0 });
    expect(await w.act('swipes.search', { query: 'x' })).toMatchObject({ rejected: expect.any(String) });
});

test('lists nothing for a missing target but echoes the request', async () => {
    const w = world(() => null);
    await w.act('swipes.open', { target: { message: 'gone' }, tokenizer });
    expect(await w.list()).toMatchObject({ target: { message: 'gone' }, items: [], current: null });
});

test('gives each card greeting in a greeting list its card position', async () => {
    const w = world(() => ({
        swipes: [
            greetingAlt('Hello there.', 'cara.png', 4, 'n0'),
            said('Hello there.\n', 'n1'),
            said('Edited in chat', 'n2'),
            greetingAlt('Second greeting', 'cara.png', 2),
        ],
        current: 0,
        cards: [cardOf('cara.png', ['Hello there.', 'Second greeting'], 0, [4, 2])],
        addsTo: 'cara.png',
        firstMessageSwipes: null,
    }));
    await w.act('swipes.open', { target: { firstMessage: true }, tokenizer });
    const view = await w.list();
    expect(view.items.map((i) => [i.id, i.card])).toEqual([
        ['n0', { avatar: 'cara.png', id: 4, position: 0, hash: hash('Hello there.') }],
        ['n1', null],
        ['n2', null],
        ['card:2:cara.png', { avatar: 'cara.png', id: 2, position: 1, hash: hash('Second greeting') }],
    ]);
    expect(view.cards).toEqual([
        {
            avatar: 'cara.png',
            ids: [4, 2],
            greetings: ['Hello there.', 'Second greeting'],
            hashes: [hash('Hello there.'), hash('Second greeting')],
            defaultPosition: 0,
        },
    ]);
    expect(view.addsTo).toBe('cara.png');
});

test("places each group greeting on its member's card", async () => {
    const w = world(() => ({
        swipes: [greetingAlt('Hi', 'ann.png', 0), greetingAlt('Hi', 'bo.png', 0), greetingAlt('Yo', 'bo.png', 1, 'n0')],
        current: 0,
        cards: [cardOf('ann.png', ['Hi']), cardOf('bo.png', ['Hi', 'Yo'], 1)],
        addsTo: null,
        firstMessageSwipes: null,
    }));
    await w.act('swipes.open', { target: { firstMessage: true }, tokenizer });
    const view = await w.list();
    expect(view.items.map((i) => [i.id, i.card?.avatar, i.card?.position])).toEqual([
        ['card:0:ann.png', 'ann.png', 0],
        ['card:0:bo.png', 'bo.png', 0],
        ['n0', 'bo.png', 1],
    ]);
    expect(view.cards.map((c) => [c.avatar, c.defaultPosition])).toEqual([
        ['ann.png', 0],
        ['bo.png', 1],
    ]);
    expect(view.addsTo).toBeNull();
});

test('keeps later positions after an empty greeting', () => {
    const items = itemsOf(
        {
            swipes: [greetingAlt('B', 'a', 9)],
            current: 0,
            cards: [cardOf('a', ['A', '', 'B'], 0, [3, 5, 9])],
            addsTo: 'a',
            firstMessageSwipes: null,
        },
        hash,
    );
    expect(items[0]!.card).toEqual({ avatar: 'a', id: 9, position: 2, hash: hash('B') });
});

test("lists greetings in card order, each with the open chat's opening that is it", async () => {
    const card = cardOf('cara.png', ['A', 'B', 'C'], 1, [0, 1, 2]);
    const w = world(() => ({
        swipes: card.greetings.map((text, k) => greetingAlt(text, 'cara.png', k)),
        current: 1,
        cards: [card],
        addsTo: 'cara.png',
        firstMessageSwipes: [
            { nodeId: 'n0', greeting: null },
            { nodeId: null, greeting: { avatar: 'cara.png', id: 2 } },
            { nodeId: null, greeting: { avatar: 'other.png', id: 1 } },
            { nodeId: 'n3', greeting: { avatar: 'cara.png', id: 0 } },
            { nodeId: null, greeting: { avatar: 'cara.png', id: 1 } },
        ],
    }));
    await w.act('swipes.open', { target: { greetings: 'cara.png' }, tokenizer });
    const view = await w.list();
    expect(view.items.map((i) => [i.id, i.card?.position, i.inChat])).toEqual([
        ['card:0:cara.png', 0, { nodeId: 'n3' }],
        ['card:1:cara.png', 1, { nodeId: null }],
        ['card:2:cara.png', 2, { nodeId: null }],
    ]);
    expect(view.chatOpen).toBe(true);
    expect(view.current).toBe(1);
});

test('shows no greeting without an open chat of the character', async () => {
    const w = world(() => ({
        swipes: [greetingAlt('A', 'cara.png', 0)],
        current: 0,
        cards: [cardOf('cara.png', ['A'])],
        addsTo: 'cara.png',
        firstMessageSwipes: null,
    }));
    await w.act('swipes.open', { target: { greetings: 'cara.png' }, tokenizer });
    const view = await w.list();
    expect(view.chatOpen).toBe(false);
    expect(view.items[0]!.inChat).toBeNull();
});

test('sends stored counts at once and each miss once counted', async () => {
    const w = world(() => swipes(['a b', 'c d e', 'f']), { 'a b': 2 });
    let release = () => {};
    w.state.hold = new Promise((resolve) => (release = resolve));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    await w.list();
    const counts = w.parts('swipes.counts');
    expect((await counts.next()).value).toEqual({ counts: { n0: 2 } });
    const again = w.parts('swipes.counts');
    expect((await again.next()).value).toEqual({ counts: { n0: 2 } });
    release();
    const patches: unknown[] = [];
    for (let next = await counts.next(); next.done !== true; next = await counts.next())
        patches.push(patchOf(next.value)?.value);
    expect(patches.reduce((all, part) => merged(all, part), { counts: {} })).toEqual({ counts: { n1: 3, n2: 1 } });
    expect(patches.every((part) => Object.keys((part as { counts: object }).counts).length > 0)).toBe(true);
    expect(w.state.counted).toEqual([['c d e', 'f']]);
    expect(await w.counts()).toEqual({ counts: { n0: 2, n1: 3, n2: 1 } });
});

test('does not request an uncountable text again', async () => {
    const w = world(() => swipes(['uncountable']));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    await w.list();
    expect(await w.counts()).toEqual({ counts: {} });
    expect(await w.counts()).toEqual({ counts: {} });
    expect(w.state.counted).toEqual([['uncountable']]);
});

test('stops counting on close', async () => {
    const w = world(() => swipes(['a', 'b', 'c']));
    let release = () => {};
    w.state.hold = new Promise((resolve) => (release = resolve));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    await w.list();
    const counts = w.parts('swipes.counts');
    await counts.next();
    await w.act('swipes.close', {});
    release();
    const told: unknown[] = [];
    for (let next = await counts.next(); next.done !== true; next = await counts.next()) told.push(next.value);
    expect(told.length).toBeLessThanOrEqual(1);
});

test('clears the target when the tab closes', async () => {
    const w = world(() => swipes(['a']));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    w.sessionClosed();
    expect((await w.list()).target).toBeNull();
});

test('counts misses nearest the current swipe first', async () => {
    const w = world(() => swipes(['a', 'b', 'c', 'd', 'e'], 3));
    await w.act('swipes.open', { target: { message: 'n3' }, tokenizer });
    await w.list();
    await w.counts();
    expect(w.state.counted[0]!.slice(0, 3)).toEqual(['d', 'c', 'e']);
});

test('counts nothing without a tokenizer', async () => {
    const w = world(() => swipes(['a']));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer: null });
    await w.list();
    expect((await w.counts()).counts).toEqual({});
    expect(w.state.counted).toEqual([]);
});

test('searches items by id with their match ranges', async () => {
    const w = world(() => swipes(['The big sister', 'nothing', 'BIG']));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    await w.list();
    expect(await w.act('swipes.search', { query: 'big' })).toEqual({ changed: ['swipes.matches'] });
    expect(await w.matches()).toEqual({
        query: 'big',
        matches: { n0: [4, 7], n2: [0, 3] },
        checked: 3,
        total: 3,
    });
    await w.act('swipes.search', { query: '  ' });
    expect((await w.matches()).matches).toBeNull();
    await w.act('swipes.search', { query: 'big' });
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    expect(await w.matches()).toEqual({ query: '', matches: null, checked: 0, total: 0 });
});

test('streams search progress and stops on a newer search', async () => {
    const texts = Array.from({ length: SEARCH_STEP * 2 + 10 }, (_, i) => (i % 100 === 0 ? `big ${i}` : `small ${i}`));
    const w = world(() => swipes(texts));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    await w.list();
    await w.act('swipes.search', { query: 'big' });
    const found = w.parts('swipes.matches');
    expect((await found.next()).value).toEqual({
        query: 'big',
        total: texts.length,
        checked: SEARCH_STEP,
        matches: { n0: [0, 3], n100: [0, 3] },
    });
    const next = patchOf((await found.next()).value)?.value as { checked: number; matches: Record<string, number[]> };
    expect(next.checked).toBeGreaterThanOrEqual(SEARCH_STEP * 2);
    expect(next.matches).toMatchObject({ n200: [0, 3], n300: [0, 3] });
    expect((await w.matches()).checked).toBe(texts.length);
    expect(Object.keys((await w.matches()).matches!)).toEqual(['n0', 'n100', 'n200', 'n300', 'n400']);
    const old = w.parts('swipes.matches');
    await old.next();
    await w.act('swipes.search', { query: 'small' });
    expect((await old.next()).done).toBe(true);
});

test('empties the views on close', async () => {
    const w = world(() => swipes(['a']));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    expect((await w.list()).items).toHaveLength(1);
    await w.act('swipes.close', {});
    expect((await w.list()).target).toBeNull();
});

const greetingsWorld = (greetings: string[]) =>
    world(() => ({
        swipes: greetings.map((text, k) => greetingAlt(text, 'cara.png', k)),
        current: greetings.length > 0 ? 0 : null,
        cards: [cardOf('cara.png', greetings, greetings.length > 0 ? 0 : null)],
        addsTo: 'cara.png',
        firstMessageSwipes: null,
    }));

test('applies greeting operations to the card they name', async () => {
    const w = greetingsWorld(['A', 'B']);
    await w.act('swipes.open', { target: { greetings: 'cara.png' }, tokenizer });
    await w.list();
    expect(await w.act('swipes.greeting', { op: 'default', avatar: 'cara.png', id: 1, hash: hash('B') })).toEqual({
        changed: [],
        own: ['swipes.list', 'swipes.counts', 'swipes.matches'],
        outcome: { firstMessage: null },
    });
    await w.act('swipes.greeting', { op: 'delete', avatar: 'cara.png', id: 1, hash: hash('B') });
    await w.act('swipes.greeting', {
        op: 'move',
        avatar: 'cara.png',
        id: 1,
        hash: hash('B'),
        side: 'before',
        target: 0,
        targetHash: hash('A'),
    });
    expect(w.state.ops).toEqual([
        ['cara.png', { op: 'default', id: 1, hash: hash('B') }],
        ['cara.png', { op: 'delete', id: 1, hash: hash('B') }],
        ['cara.png', { op: 'move', id: 1, hash: hash('B'), side: 'before', target: 0, targetHash: hash('A') }],
    ]);
});

test("applies greeting-list operations to the open chat's character card", async () => {
    const w = world(() => ({
        swipes: [greetingAlt('A', 'cara.png', 0, 'n0')],
        current: 0,
        cards: [cardOf('cara.png', ['A'])],
        addsTo: 'cara.png',
        firstMessageSwipes: null,
    }));
    await w.act('swipes.open', { target: { firstMessage: true }, tokenizer });
    await w.list();
    const added = await w.act('swipes.add', { avatar: 'cara.png', text: 'New', change: 'p/1' });
    expect('outcome' in added && added.outcome).toEqual({ stored: 'New', id: 7 });
    expect(w.state.ops).toEqual([['cara.png', { op: 'add', text: 'New' }]]);
    expect(await w.edits()).toEqual({ includes: { 'cara.png/7': 'p/1' }, undo: [], redo: [] });
    const blank = await w.act('swipes.add', { avatar: 'cara.png', text: ' \n', change: 'p/2' });
    expect('outcome' in blank && blank.outcome).toEqual({ blank: true });
    w.state.same = { id: 0, position: 0 };
    const same = await w.act('swipes.add', { avatar: 'cara.png', text: 'A', change: 'p/3' });
    expect('outcome' in same && same.outcome).toEqual({ same: 0 });
    expect(w.state.ops).toHaveLength(1);
});

test("updates each group member's card by its own greetings only", async () => {
    const w = world(() => ({
        swipes: [greetingAlt('Hi', 'ann.png', 0), greetingAlt('Yo', 'bo.png', 0)],
        current: 0,
        cards: [cardOf('ann.png', ['Hi']), cardOf('bo.png', ['Yo'])],
        addsTo: null,
        firstMessageSwipes: null,
    }));
    await w.act('swipes.open', { target: { firstMessage: true }, tokenizer });
    await w.list();
    await w.act('swipes.greeting', { op: 'delete', avatar: 'bo.png', id: 0, hash: hash('Yo') });
    await w.act('swipes.greeting', { op: 'default', avatar: 'ann.png', id: 0, hash: hash('Hi') });
    expect(await w.act('swipes.add', { avatar: 'ann.png', text: 'x', change: 'p/1' })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(await w.act('swipes.greeting', { op: 'delete', avatar: 'cara.png', id: 0, hash: hash('Hi') })).toMatchObject(
        { rejected: expect.any(String) },
    );
    expect(w.state.ops).toEqual([
        ['bo.png', { op: 'delete', id: 0, hash: hash('Yo') }],
        ['ann.png', { op: 'default', id: 0, hash: hash('Hi') }],
    ]);
});

test("rejects greeting operations on a message's swipes", async () => {
    const w = world(() => swipes(['a']));
    await w.act('swipes.open', { target: { message: 'n0' }, tokenizer });
    await w.list();
    expect(await w.act('swipes.add', { avatar: 'cara.png', text: 'x', change: 'p/1' })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(w.state.ops).toEqual([]);
});

test('explains a rejected operation', async () => {
    const w = greetingsWorld(['A']);
    await w.act('swipes.open', { target: { greetings: 'cara.png' }, tokenizer });
    await w.list();
    w.state.reject = 'expected_hash does not match';
    expect(await w.act('swipes.greeting', { op: 'delete', avatar: 'cara.png', id: 0, hash: 1 })).toEqual({
        rejected: 'expected_hash does not match',
    });
});

test('identifies a greeting by its id regardless of position and text', () => {
    const listed = (greetings: [number, string][]): Listed => ({
        swipes: greetings.map(([id, text]) => greetingAlt(text, 'a', id)),
        current: 0,
        cards: [
            cardOf(
                'a',
                greetings.map(([, text]) => text),
                0,
                greetings.map(([id]) => id),
            ),
        ],
        addsTo: 'a',
        firstMessageSwipes: null,
    });
    const ids = (greetings: [number, string][]) => itemsOf(listed(greetings), hash).map((i) => i.id);
    expect(
        ids([
            [0, 'Hello'],
            [1, 'Goodbye!'],
        ]),
    ).toEqual(['card:0:a', 'card:1:a']);
    expect(
        ids([
            [1, 'Goodbye!'],
            [0, 'Hello, edited'],
        ]),
    ).toEqual(['card:1:a', 'card:0:a']);
    expect(
        ids([
            [0, 'Hello'],
            [1, 'Hello'],
        ]),
    ).toEqual(['card:0:a', 'card:1:a']);
});

test('itemsOf marks a card greeting only when the engine names it', () => {
    const items = itemsOf(
        {
            swipes: [said('Same', 'n0'), greetingAlt('Same', 'a', 2, 'n1')],
            current: 0,
            cards: [cardOf('a', ['Other', 'Same'], 0, [1, 2])],
            addsTo: 'a',
            firstMessageSwipes: null,
        },
        hash,
    );
    expect(items.map((i) => i.card?.position ?? null)).toEqual([null, 1]);
});

test('itemsOf gives a greeting deleted from its card no card position', () => {
    const items = itemsOf(
        {
            swipes: [greetingAlt('Hi', 'a', 7)],
            current: 0,
            cards: [cardOf('a', ['Hi'], 0, [1])],
            addsTo: 'a',
            firstMessageSwipes: null,
        },
        hash,
    );
    expect(items[0]!.card).toBeNull();
});

test("moves a swipe among its message's swipes and reports the current one", async () => {
    const w = world(() => swipes(['one', 'two', 'three', 'four'], 1));
    await w.act('swipes.open', { target: { message: 'n1' }, tokenizer });
    await w.list();
    expect(await w.act('swipes.move', { nodeId: 'n3', side: 'after', target: 'n0' })).toMatchObject({
        outcome: { current: 2 },
    });
    expect(await w.act('swipes.move', { nodeId: 'n2', side: 'before', target: 'n1' })).toMatchObject({
        outcome: { current: 2 },
    });
    expect(await w.act('swipes.move', { nodeId: 'n1', side: 'before', target: 'n0' })).toMatchObject({
        outcome: { current: 0 },
    });
    expect(w.state.moves).toEqual([
        ['n3', { after: 'n0' }],
        ['n2', { after: 'n0' }],
        ['n1', { first: true }],
    ]);
    expect(await w.act('swipes.move', { nodeId: 'n1', side: 'after', target: 'n9' })).toMatchObject({
        rejected: expect.any(String),
    });
});

test('rejects moving greetings', async () => {
    const w = world(() => swipes(['one', 'two']));
    await w.act('swipes.open', { target: { firstMessage: true }, tokenizer });
    expect(await w.act('swipes.move', { nodeId: 'n1', side: 'before', target: 'n0' })).toMatchObject({
        rejected: expect.any(String),
    });
    expect(w.state.moves).toEqual([]);
});

test("writes a card greeting's text as a shared document, and undoes the tab's write", async () => {
    const w = greetingsWorld(['Hi']);
    w.state.texts['cara.png/0'] = 'Hi';
    await w.act('swipes.open', { target: { greetings: 'cara.png' }, tokenizer });
    await w.list();
    const write = {
        avatar: 'cara.png',
        id: 0,
        text: 'Hi there',
        changes: [{ from: 2, to: 2, insert: ' there', deleted: '' }],
    };
    const written = await w.act('swipes.write', { ...write, change: 'p/1' });
    expect('outcome' in written && written.outcome).toEqual({ stored: 'Hi there' });
    expect(w.state.texts['cara.png/0']).toBe('Hi there');
    expect(await w.edits()).toEqual({ includes: { 'cara.png/0': 'p/1' }, undo: ['cara.png/0'], redo: [] });
    const blank = await w.act('swipes.write', {
        ...write,
        text: '',
        changes: [{ from: 0, to: 8, insert: '', deleted: 'Hi there' }],
        change: 'p/2',
    });
    expect('outcome' in blank && blank.outcome).toEqual({ blank: true });
    await w.act('swipes.undo', { avatar: 'cara.png', id: 0 });
    expect(w.state.texts['cara.png/0']).toBe('Hi');
    expect(await w.edits()).toMatchObject({ undo: [], redo: ['cara.png/0'] });
    expect(await w.act('swipes.write', { ...write, avatar: 'b.png', change: 'p/3' })).toEqual({
        rejected: 'No card to change.',
    });
});
