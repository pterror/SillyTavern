import { expect, test } from 'vite-plus/test';
import {
    CARD_VIEW,
    EDITS_VIEW,
    GREETINGS_VIEW,
    IMAGE_VIEW,
    NAMES_VIEW,
    TAB_VIEW,
    greetingKey,
    greetingOfKey,
} from './protocol.ts';
import type {
    CardValue,
    CardView,
    DraftChange,
    EditsView,
    Field,
    GreetingsView,
    ImageView,
    Part,
    TabView,
} from './protocol.ts';
import { TYPING_RUN, characterEditorFeature } from './server.ts';
import type { Ports, Written } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };

// Single replacement turning `from` into `to`: the span between their common prefix and common suffix.
const replacement = (from: string, to: string) => {
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from.at(-1 - end) === to.at(-1 - end)) end++;
    return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
};

// Stand-in for `src/draft-merge.js`, handling only single-replacement edits.
const baseOf = (text: string, changes: DraftChange[]) => {
    if (changes.length !== 1) return changes.length === 0 ? text : null;
    const [{ from, insert, deleted }] = changes as [DraftChange];
    if (text.slice(from, from + insert.length) !== insert) return null;
    return text.slice(0, from) + deleted + text.slice(from + insert.length);
};
const mergeApart = (base: string, current: string, saved: string) => {
    if (saved === base || saved === current) return current;
    if (current === base) return saved;
    const [mine, theirs] = [replacement(base, saved), replacement(base, current)];
    if (mine.from < theirs.to && theirs.from < mine.to) return null;
    const [first, second] = mine.from <= theirs.from ? [mine, theirs] : [theirs, mine];
    if (first.to > second.from) return null;
    return (
        base.slice(0, first.from) +
        first.insert +
        base.slice(first.to, second.from) +
        second.insert +
        base.slice(second.to)
    );
};

// In-memory store: characters by id, with field values and change history.
function stand() {
    const cards = new Map<
        string,
        { name: string; values: Partial<Record<Part, CardValue>>; greetings: number[]; next: number }
    >();
    const history: { id: string; character: string; field: Part; value: CardValue; session: string | null }[] = [];
    let next = 0;
    const shown = new Map<string, number>();
    const images = new Map<string, string | null>();
    const created: { made: string; image: string | null }[] = [];
    const tabs = new Map<string, string>();
    const valueOf = (character: string, field: Part) =>
        cards.get(character)?.values[field] ?? (field === 'talkativeness' ? null : '');
    // External write that records no history.
    const overwrite = (character: string, field: Part, value: CardValue) => {
        cards.get(character)!.values[field] = value;
    };
    const ports: Ports = {
        readCard: async (_user, character) => {
            const card = cards.get(character);
            if (!card) return null;
            const values = Object.fromEntries(
                ['description', 'personality', 'talkativeness'].map((field) => [
                    field,
                    valueOf(character, field as Field),
                ]),
            );
            return {
                picture: null,
                name: card.name,
                values: values as Record<Field, CardValue>,
                fav: false,
                lorebook: null,
                extraBooks: [],
                hasSource: false,
            };
        },
        edit: async (who, character, field, decide) => {
            if (!cards.has(character)) return 'missing';
            const greeting = greetingOfKey(field);
            const greetings = cards.get(character)!.greetings;
            if (greeting !== null && !greetings.includes(greeting)) return 'gone';
            const current = valueOf(character, field);
            const decided = decide(current);
            if ('refused' in decided) return decided;
            if (greeting !== null && decided.value !== current) {
                if (decided.value === '') return { blank: true };
                const same = greetings.find(
                    (each) => each !== greeting && valueOf(character, greetingKey(each)) === decided.value,
                );
                if (same !== undefined) return { same };
            }
            const last = history.findLast((each) => each.character === character && each.field === field);
            const ends = last === undefined || JSON.stringify(last.value) === JSON.stringify(current);
            const previous = ends ? (last?.id ?? null) : null;
            if (JSON.stringify(decided.value) === JSON.stringify(current))
                return { change: null, previous, value: current };
            const id = String(next++);
            history.push({ id, character, field, value: decided.value, session: who.session });
            cards.get(character)!.values[field] = decided.value;
            const written: Written = { change: id, previous, value: decided.value };
            return ends && last !== undefined ? written : { ...written, before: current };
        },
        around: async (_user, character, field, to, from) => {
            const of = history.filter((each) => each.character === character && each.field === field);
            const after = of.find((each) => each.id === to);
            const at = of.findIndex((each) => each.id === from);
            if (!after || at < 0) return null;
            return { after: after.value, before: at === 0 ? '' : of[at - 1]!.value };
        },
        readGreetings: async (_user, character) => {
            const card = cards.get(character);
            if (!card) return null;
            const list = card.greetings.map((id) => {
                const text = String(valueOf(character, greetingKey(id)));
                return { id, text, hash: text.length };
            });
            return { list, defaultId: card.greetings[0] ?? null };
        },
        shownGreeting: async (context, character) => shown.get(`${context.session}/${character}`) ?? null,
        showGreeting: async (context, character, id, hash) => {
            if (String(valueOf(character, greetingKey(id))).length !== hash) return false;
            shown.set(`${context.session}/${character}`, id);
            return true;
        },
        changeGreetings: async (_context, character, change) => {
            const card = cards.get(character)!;
            if (change.op === 'add') {
                const same = card.greetings.find((id) => valueOf(character, greetingKey(id)) === change.text);
                if (same !== undefined) return { ok: false, reason: 'Same as another.', same };
                const id = card.next++;
                card.greetings.splice(change.position ?? card.greetings.length, 0, id);
                card.values[greetingKey(id)] = change.text;
                return { ok: true, id };
            }
            if (String(valueOf(character, greetingKey(change.id))).length !== change.hash)
                return { ok: false, reason: 'Changed.' };
            const without = card.greetings.filter((id) => id !== change.id);
            if (change.op === 'delete') card.greetings = without;
            if (change.op === 'move') {
                const at = without.indexOf(change.target) + (change.side === 'after' ? 1 : 0);
                card.greetings = without.toSpliced(at, 0, change.id);
            }
            if (change.op === 'default') card.greetings = [change.id, ...without];
            return { ok: true };
        },
        baseOf,
        mergeApart,
        changeGreetingList: (list, change) => {
            const at = (id: number) => list.greetings.findIndex((each) => each.id === id);
            if (change.op === 'add') {
                if (change.text === '') return { ok: false, reason: 'Empty.' };
                const same = list.greetings.find((each) => each.text === change.text);
                if (same) return { ok: false, reason: 'Same as another.', sameId: same.id };
                const id = list.nextId;
                const greetings = list.greetings.toSpliced(change.position ?? list.greetings.length, 0, {
                    id,
                    text: change.text,
                });
                const defaultId = list.greetings.length === 0 ? id : list.defaultId;
                return { ok: true, list: { greetings, defaultId, nextId: id + 1 }, id };
            }
            const found = list.greetings[at(change.id)];
            if (found?.text.length !== change.hash) return { ok: false, reason: 'Changed.' };
            if (change.op === 'delete') {
                const greetings = list.greetings.filter((each) => each.id !== change.id);
                const defaultId = list.defaultId === change.id ? null : list.defaultId;
                return { ok: true, list: { ...list, greetings, defaultId } };
            }
            if (change.op === 'move') {
                const without = list.greetings.filter((each) => each.id !== change.id);
                const to = without.findIndex((each) => each.id === change.target) + (change.side === 'after' ? 1 : 0);
                return { ok: true, list: { ...list, greetings: without.toSpliced(to, 0, found) } };
            }
            return { ok: true, list: { ...list, defaultId: change.op === 'default' ? change.id : null } };
        },
        hashGreeting: (text) => text.length,
        readImage: async (_user, session) => images.get(session) ?? null,
        writeImage: async (_user, session, image) => {
            images.set(session, image);
        },
        imageOf: async ({ name }) => (name === 'broken.png' ? { refused: 'broken' } : `data:${name}`),
        create: async (_context, made, given) => {
            if (made.world === 'broken') return { refused: 'broken' };
            const id = String(cards.size + 100);
            cards.set(id, { name: made.name, values: made.values, greetings: [], next: 0 });
            created.push({ made: made.name, image: given });
            return { character: id, missing: { tags: 0, lorebooks: [] } };
        },
        counts: async (_user, _tab, character) => (cards.has(character) ? { counts: null, contextSize: 8192 } : null),
        names: async (_context, character) => ({ values: { '{{char}}': cards.get(character)?.name ?? null } }),
        shownTab: async ({ session }) => tabs.get(session) ?? null,
        showTab: async ({ session }, tab) => {
            tabs.set(session, tab);
        },
    };
    const editor = characterEditorFeature(ports);
    const context = (session: string): ActionContext => ({
        user,
        session,
        actsFor: session,
        device: null,
        chat: null,
        upload: null,
    });
    const act = (session: string, type: string, payload: unknown, name?: string): Promise<ActionResult> => {
        const upload = name === undefined ? null : { path: name, name, type: 'image/png', size: 1 };
        return editor.feature.actions[type]!({ ...context(session), upload }, payload);
    };
    const card = async (session: string) => (await editor.feature.views[CARD_VIEW]!(context(session))) as CardView;
    const edits = async (session: string) => (await editor.feature.views[EDITS_VIEW]!(context(session))) as EditsView;
    const greetings = async (session: string) =>
        (await editor.feature.views[GREETINGS_VIEW]!(context(session))) as GreetingsView;
    const image = async (session: string) => (await editor.feature.views[IMAGE_VIEW]!(context(session))) as ImageView;
    const shownTab = async (session: string) => (await editor.feature.views[TAB_VIEW]!(context(session))) as TabView;
    return { editor, cards, history, overwrite, act, card, edits, greetings, image, images, created, shownTab };
}

const rejected = (result: ActionResult) => ('rejected' in result ? result.rejected : null);
const outcome = (result: ActionResult) => result.outcome;

// `characterEditor.write` payload for typing `to` over `from` as one replacement.
const typed = (from: string, to: string, change: string, field: Field = 'description') => {
    const one = replacement(from, to);
    const changes: DraftChange[] = [{ ...one, deleted: from.slice(one.from, one.to) }];
    return { field, text: to, changes, change };
};

const ROGUE = '7';
const withRogue = () => {
    const s = stand();
    s.cards.set(ROGUE, {
        name: 'Rogue',
        values: { description: 'A rogue.', [greetingKey(0)]: 'Hi.', [greetingKey(1)]: 'Hello.' },
        greetings: [0, 1],
        next: 2,
    });
    return s;
};

test('a tab opens a character: its card, its subject keyed by its id, gone once it is deleted', async () => {
    const { editor, cards, act, card, edits } = withRogue();
    expect(await card('t1')).toEqual({ card: null });
    expect(await editor.feature.subject!(user, 't1')).toBeNull();
    expect(rejected(await act('t1', 'characterEditor.open', { character: '9' }))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.open', { character: ROGUE }))).toBeNull();
    expect((await card('t1')).card).toMatchObject({
        character: ROGUE,
        name: 'Rogue',
        text: { description: 'A rogue.', personality: '' },
        values: { talkativeness: null },
    });
    expect(await edits('t1')).toEqual({ includes: {}, undo: [], redo: [], typedName: null });
    expect(await editor.feature.subject!(user, 't1')).toEqual({ name: 'Rogue', key: `character:${ROGUE}` });
    cards.get(ROGUE)!.name = 'Thief';
    expect(await editor.feature.subject!(user, 't1')).toMatchObject({ name: 'Thief' });
    cards.delete(ROGUE);
    expect(await editor.feature.subject!(user, 't1')).toBe('gone');
    expect(rejected(await act('t1', 'characterEditor.write', typed('A rogue.', 'A rogue!', 'e1')))).not.toBeNull();
});

test('a write over the stored text is stored with history, and names the edit it holds', async () => {
    const { act, card, edits, history } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    const result = await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'e1'));
    expect(outcome(result)).toEqual({ stored: 'A sly rogue.' });
    expect((await card('t1')).card?.text.description).toBe('A sly rogue.');
    expect(history.map((each) => [each.value, each.session])).toEqual([['A sly rogue.', 't1']]);
    expect(await edits('t1')).toEqual({
        includes: { description: 'e1' },
        undo: ['description'],
        redo: [],
        typedName: null,
    });
    expect(rejected(await act('t1', 'characterEditor.write', { ...typed('x', 'y', 'e2'), text: 'z' }))).not.toBeNull();
});

test('a write made against a stale text is laid over it when the edits are apart, else refused with it', async () => {
    const { act, card, edits } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t2', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'a1'));

    // Tab 2's base is still "A rogue."; its edit doesn't overlap tab 1's, so it merges.
    const apart = await act('t2', 'characterEditor.write', typed('A rogue.', 'A rogue. Quick.', 'b1'));
    expect(outcome(apart)).toEqual({ stored: 'A sly rogue. Quick.' });
    expect((await edits('t2')).includes).toEqual({ description: 'b1' });

    // Overlapping edit to "rogue": refused as stale, nothing stored.
    await act('t1', 'characterEditor.write', typed('A sly rogue. Quick.', 'A sly thief. Quick.', 'a2'));
    const clash = await act('t2', 'characterEditor.write', typed('A sly rogue. Quick.', 'A sly bandit. Quick.', 'b2'));
    expect(outcome(clash)).toEqual({ stale: 'A sly thief. Quick.' });
    expect((await card('t2')).card?.text.description).toBe('A sly thief. Quick.');
    expect((await edits('t2')).includes).toEqual({ description: 'b1' });
});

test('typing is one undo step per run; undo and redo lay the step over what others wrote since', async () => {
    const { act, card, edits } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t2', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'a1'));
    await act('t1', 'characterEditor.write', typed('A sly rogue.', 'A sly old rogue.', 'a2'));
    expect((await edits('t1')).undo).toEqual(['description']);
    await act('t2', 'characterEditor.write', typed('A sly old rogue.', 'A sly old rogue. Quick.', 'b1'));

    expect(rejected(await act('t2', 'characterEditor.redo', { field: 'description' }))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.undo', { field: 'description' }))).toBeNull();
    expect((await card('t1')).card?.text.description).toBe('A rogue. Quick.');
    expect(await edits('t1')).toMatchObject({ undo: [], redo: ['description'] });
    expect(rejected(await act('t1', 'characterEditor.undo', { field: 'description' }))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.redo', { field: 'description' }))).toBeNull();
    expect((await card('t1')).card?.text.description).toBe('A sly old rogue. Quick.');
    expect(await edits('t1')).toMatchObject({ undo: ['description'], redo: [] });

    // Another tab overwrote the step's text: the undo is refused and the step kept.
    await act('t2', 'characterEditor.write', typed('A sly old rogue. Quick.', 'A grey rogue. Quick.', 'b2'));
    expect(rejected(await act('t1', 'characterEditor.undo', { field: 'description' }))).not.toBeNull();
    expect((await edits('t1')).undo).toEqual(['description']);
    expect((await card('t1')).card?.text.description).toBe('A grey rogue. Quick.');
});

test('canceling an edit keeps what another tab wrote apart from it, and says when it couldn’t', async () => {
    const { act, card } = withRogue();
    const text = async () => (await card('t1')).card?.text.description;
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t2', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.write', { ...typed('A rogue.', 'A sly rogue.', 'a1'), edit: 'a' });
    await act('t2', 'characterEditor.write', typed('A sly rogue.', 'A sly rogue. Quick.', 'b1'));
    const apart = await act('t1', 'characterEditor.cancel', { field: 'description', edit: 'a', change: 'a1' });
    expect(outcome(apart)).toEqual({ overwrote: false, removed: false });
    expect(await text()).toBe('A rogue. Quick.');

    await act('t1', 'characterEditor.write', { ...typed('A rogue. Quick.', 'A thief. Quick.', 'a2'), edit: 'c' });
    await act('t2', 'characterEditor.write', typed('A thief. Quick.', 'A bandit. Quick.', 'b2'));
    const same = await act('t1', 'characterEditor.cancel', { field: 'description', edit: 'c', change: 'a2' });
    expect(outcome(same)).toEqual({ overwrote: true, removed: false });
    expect(await text()).toBe('A rogue. Quick.');
    await act('t1', 'characterEditor.undo', { field: 'description' });
    expect(await text()).toBe('A bandit. Quick.');
});

test('writes apart in time, or with another write between, are steps of their own', async () => {
    const { act, edits } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t2', 'characterEditor.open', { character: ROGUE });
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
        await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'a1'));
        now += TYPING_RUN;
        await act('t1', 'characterEditor.write', typed('A sly rogue.', 'A sly old rogue.', 'a2'));
        await act('t2', 'characterEditor.write', typed('A sly old rogue.', 'A sly old rogue!', 'b1'));
        await act('t1', 'characterEditor.write', typed('A sly old rogue!', 'A sly old rogue!!', 'a3'));
        await act('t1', 'characterEditor.write', typed('', 'Quiet.', 'a4', 'personality'));
    } finally {
        Date.now = realNow;
    }
    expect((await edits('t1')).undo).toEqual(['personality', 'description']);
    // Undoing one field leaves other fields' steps.
    await act('t1', 'characterEditor.undo', { field: 'description' });
    await act('t1', 'characterEditor.undo', { field: 'description' });
    expect(await edits('t1')).toMatchObject({ undo: ['personality', 'description'], redo: ['description'] });
});

test('a written value that the history doesn’t hold is undone to what it was', async () => {
    const { act, card, overwrite } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'a1'));
    overwrite(ROGUE, 'description', 'Imported.');
    const realNow = Date.now;
    Date.now = () => realNow() + TYPING_RUN;
    try {
        await act('t1', 'characterEditor.write', typed('Imported.', 'Imported again.', 'a2'));
    } finally {
        Date.now = realNow;
    }
    await act('t1', 'characterEditor.undo', { field: 'description' });
    expect((await card('t1')).card?.text.description).toBe('Imported.');
});

test('a set is stored over the value its control showed, else refused with the value now; one undo step', async () => {
    const { act, card, edits } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    expect(outcome(await act('t1', 'characterEditor.set', { field: 'talkativeness', value: 0.8, base: null }))).toEqual(
        {
            stored: 0.8,
        },
    );
    expect(outcome(await act('t2', 'characterEditor.open', { character: ROGUE }))).toBeUndefined();
    const stale = await act('t2', 'characterEditor.set', { field: 'talkativeness', value: 0.2, base: null });
    expect(outcome(stale)).toEqual({ stale: 0.8 });
    expect(outcome(await act('t2', 'characterEditor.set', { field: 'talkativeness', value: 0.8, base: null }))).toEqual(
        {
            stored: 0.8,
        },
    );
    expect((await card('t1')).card?.values.talkativeness).toBe(0.8);
    expect((await edits('t1')).undo).toEqual(['talkativeness']);
    await act('t1', 'characterEditor.undo', { field: 'talkativeness' });
    expect((await card('t1')).card?.values.talkativeness).toBeNull();
});

// `characterEditor.greetingWrite` payload for typing `to` over `from`.
const greetingTyped = (id: number, from: string, to: string, change: string) => {
    const { field: _, ...rest } = typed(from, to, change);
    return { id, ...rest };
};

test('greetings: written as typed with history and undo, held when blank or another greeting’s text', async () => {
    const { act, edits, greetings, history } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    expect(await greetings('t1')).toEqual({
        greetings: {
            character: ROGUE,
            list: [
                { id: 0, text: 'Hi.', hash: 3 },
                { id: 1, text: 'Hello.', hash: 6 },
            ],
            defaultId: 0,
        },
        shown: null,
    });
    const written = await act('t1', 'characterEditor.greetingWrite', greetingTyped(1, 'Hello.', 'Hello there.', 'g1'));
    expect(outcome(written)).toEqual({ stored: 'Hello there.', id: 1 });
    expect(history.at(-1)).toMatchObject({ field: 'greeting:1', session: 't1' });
    expect(await edits('t1')).toMatchObject({ includes: { 'greeting:1': 'g1' }, undo: ['greeting:1'] });

    expect(
        outcome(await act('t1', 'characterEditor.greetingWrite', greetingTyped(1, 'Hello there.', 'Hi.', 'g2'))),
    ).toEqual({ same: 0 });
    expect(
        outcome(await act('t1', 'characterEditor.greetingWrite', greetingTyped(1, 'Hello there.', '', 'g3'))),
    ).toEqual({ blank: true });
    expect((await greetings('t1')).greetings?.list[1]?.text).toBe('Hello there.');
    expect(rejected(await act('t1', 'characterEditor.greetingWrite', greetingTyped(7, 'x', 'y', 'g4')))).not.toBeNull();

    expect(rejected(await act('t1', 'characterEditor.undo', { field: 'greeting:1' }))).toBeNull();
    expect((await greetings('t1')).greetings?.list[1]?.text).toBe('Hello.');
    expect(await edits('t1')).toMatchObject({ undo: [], redo: ['greeting:1'] });
});

test('greetings: added with their first edit, deleted, moved, made default, and the one shown kept', async () => {
    const { act, edits, greetings } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    expect(outcome(await act('t1', 'characterEditor.greetingAdd', { text: 'Hi.', change: 'a0' }))).toEqual({ same: 0 });
    expect(outcome(await act('t1', 'characterEditor.greetingAdd', { text: '', change: 'a0' }))).toEqual({
        blank: true,
    });
    const added = await act('t1', 'characterEditor.greetingAdd', { text: 'Hey.', change: 'a1' });
    expect(outcome(added)).toEqual({ stored: 'Hey.', id: 2 });
    expect((await edits('t1')).includes).toEqual({ 'greeting:2': 'a1' });
    const ids = async () => (await greetings('t1')).greetings?.list.map((each) => each.id);
    expect(await ids()).toEqual([0, 1, 2]);

    const move = { op: 'move', id: 2, hash: 4, side: 'before', target: 0, targetHash: 3 };
    expect(rejected(await act('t1', 'characterEditor.greeting', move))).toBeNull();
    expect(await ids()).toEqual([2, 0, 1]);
    expect(rejected(await act('t1', 'characterEditor.greeting', { op: 'delete', id: 0, hash: 99 }))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.greeting', { op: 'delete', id: 0, hash: 3 }))).toBeNull();
    expect(await ids()).toEqual([2, 1]);
    expect(rejected(await act('t1', 'characterEditor.greeting', { op: 'default', id: 1, hash: 6 }))).toBeNull();
    expect((await greetings('t1')).greetings?.defaultId).toBe(1);

    expect(rejected(await act('t1', 'characterEditor.showGreeting', { id: 2, hash: 4, order: 1 }))).toBeNull();
    expect((await greetings('t1')).shown).toBe(2);
    expect(rejected(await act('t1', 'characterEditor.showGreeting', { id: 2, hash: 5, order: 2 }))).not.toBeNull();
});

test('undo and redo are per part: a new step of one part ends only that part’s redo', async () => {
    const { act, edits } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'a1'));
    await act('t1', 'characterEditor.write', typed('', 'Quiet.', 'a2', 'personality'));
    expect(rejected(await act('t1', 'characterEditor.undo', { field: 'description' }))).toBeNull();
    expect(await edits('t1')).toMatchObject({ undo: ['personality'], redo: ['description'] });
    await act('t1', 'characterEditor.write', typed('Quiet.', 'Quiet!', 'a3', 'personality'));
    expect((await edits('t1')).redo).toEqual(['description']);
    await act('t1', 'characterEditor.write', typed('A rogue.', 'A rogue!', 'a4'));
    expect((await edits('t1')).redo).toEqual([]);
});

test('the list of greetings has its own undo: adds, deletes and moves, apart from the greetings’ text', async () => {
    const { act, edits, greetings } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    const list = async () => (await greetings('t1')).greetings?.list.map((each) => each.text);
    const undo = (field = 'greetings') => act('t1', 'characterEditor.undo', { field });
    const redo = (field = 'greetings') => act('t1', 'characterEditor.redo', { field });

    await act('t1', 'characterEditor.greetingAdd', { text: 'Hey.', change: 'a1' });
    await act('t1', 'characterEditor.greetingWrite', greetingTyped(2, 'Hey.', 'Hey you.', 'a2'));
    expect((await edits('t1')).undo).toEqual(['greeting:2', 'greetings']);
    await act('t1', 'characterEditor.greeting', {
        op: 'move',
        id: 2,
        hash: 8,
        side: 'before',
        target: 0,
        targetHash: 3,
    });
    await act('t1', 'characterEditor.greeting', { op: 'delete', id: 0, hash: 3 });
    expect(await list()).toEqual(['Hey you.', 'Hello.']);

    // Undoing the delete re-adds "Hi." at its position, as the default, under a new id.
    const restored = await undo();
    expect(outcome(restored)).toEqual({ show: 3 });
    expect(await list()).toEqual(['Hey you.', 'Hi.', 'Hello.']);
    expect(outcome(await undo())).toEqual({ show: 2 });
    expect(await list()).toEqual(['Hi.', 'Hello.', 'Hey you.']);
    // Undoing the add deletes the greeting with its current text; its text step remains.
    expect(outcome(await undo())).toEqual({ show: 1 });
    expect(await list()).toEqual(['Hi.', 'Hello.']);
    expect(rejected(await undo())).not.toBeNull();
    expect(await edits('t1')).toMatchObject({ undo: ['greeting:2'], redo: ['greetings'] });

    await redo();
    expect(await list()).toEqual(['Hi.', 'Hello.', 'Hey you.']);
    await redo();
    expect(await list()).toEqual(['Hey you.', 'Hi.', 'Hello.']);
    await redo();
    expect(await list()).toEqual(['Hey you.', 'Hello.']);
    expect(rejected(await redo())).not.toBeNull();
    // A text step for a deleted greeting is dropped.
    expect(rejected(await undo('greeting:2'))).not.toBeNull();
    expect((await edits('t1')).undo).toEqual(['greetings']);
});

test('a move is undone beside the greeting it was next to, and refused when neither is there', async () => {
    const { act, cards, greetings } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.greetingAdd', { text: 'Hey.', change: 'a1' });
    await act('t1', 'characterEditor.greeting', {
        op: 'move',
        id: 0,
        hash: 3,
        side: 'after',
        target: 2,
        targetHash: 4,
    });
    const ids = async () => (await greetings('t1')).greetings?.list.map((each) => each.id);
    expect(await ids()).toEqual([1, 2, 0]);
    cards.get(ROGUE)!.greetings = [2, 0, 1];
    await act('t1', 'characterEditor.undo', { field: 'greetings' });
    expect(await ids()).toEqual([2, 0, 1]);
    cards.get(ROGUE)!.greetings = [0, 2];
    expect(rejected(await act('t1', 'characterEditor.redo', { field: 'greetings' }))).toBeNull();
    // Greeting 1 (its next neighbor before the undo) is gone, so it moves back after 2 (its previous neighbor).
    expect(await ids()).toEqual([2, 0]);
    await act('t1', 'characterEditor.undo', { field: 'greetings' });
    cards.get(ROGUE)!.greetings = [0];
    expect(rejected(await act('t1', 'characterEditor.redo', { field: 'greetings' }))).not.toBeNull();
});

test('each tab’s pager shows its own greeting', async () => {
    const { act, greetings } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t2', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.showGreeting', { id: 1, hash: 6, order: 1 });
    expect((await greetings('t1')).shown).toBe(1);
    expect((await greetings('t2')).shown).toBeNull();
});

test('a new character is the tab’s own: written, undone and redone as a stored one, its subject keyless', async () => {
    const { editor, act, card, edits, history } = stand();
    expect(rejected(await act('t1', 'characterEditor.newParts', { name: 'Nobody' }))).not.toBeNull();
    await act('t1', 'characterEditor.new', {});
    expect((await card('t1')).card).toMatchObject({
        character: '',
        name: '',
        text: { description: '' },
        values: { talkativeness: null },
        new: { extraBooks: [], tags: [], tagUses: {}, crop: null },
    });
    expect(await editor.feature.subject!(user, 't1')).toEqual({ name: '' });
    await act('t1', 'characterEditor.newParts', { name: 'Bard', fav: true, tags: ['t'], extraBooks: ['Lore'] });
    await act('t1', 'characterEditor.newParts', { tagUses: { t: false } });
    expect((await card('t1')).card).toMatchObject({
        name: 'Bard',
        fav: true,
        new: { tags: ['t'], tagUses: { t: false }, extraBooks: ['Lore'] },
    });
    expect(await editor.feature.subject!(user, 't1')).toEqual({ name: 'Bard' });

    expect(outcome(await act('t1', 'characterEditor.write', typed('', 'A bard.', 'e1')))).toEqual({
        stored: 'A bard.',
    });
    expect(outcome(await act('t1', 'characterEditor.write', typed('A bard.', 'A bold bard.', 'e2')))).toEqual({
        stored: 'A bold bard.',
    });
    // An overlapping write is refused with the current text.
    expect(outcome(await act('t1', 'characterEditor.write', typed('A bard.', 'A poet.', 'e3')))).toEqual({
        stale: 'A bold bard.',
    });
    await act('t1', 'characterEditor.set', { field: 'talkativeness', value: 0.8, base: null });
    expect(await edits('t1')).toEqual({
        includes: { description: 'e2' },
        undo: ['talkativeness', 'description'],
        redo: [],
        typedName: null,
    });
    expect(history).toEqual([]);

    await act('t1', 'characterEditor.undo', { field: 'description' });
    expect((await card('t1')).card?.text.description).toBe('');
    await act('t1', 'characterEditor.undo', { field: 'talkativeness' });
    expect((await card('t1')).card?.values.talkativeness).toBeNull();
    await act('t1', 'characterEditor.redo', { field: 'description' });
    expect((await card('t1')).card?.text.description).toBe('A bold bard.');

    // New characters are per tab.
    await act('t2', 'characterEditor.new', {});
    expect((await card('t2')).card?.text.description).toBe('');
});

test('a new character’s greetings follow a card’s rules, with the list’s undo and the pager’s greeting', async () => {
    const { act, greetings, edits } = stand();
    await act('t1', 'characterEditor.new', {});
    const list = async () => (await greetings('t1')).greetings?.list.map((each) => each.text);
    expect(outcome(await act('t1', 'characterEditor.greetingAdd', { text: 'Hi.', change: 'a1' }))).toEqual({
        stored: 'Hi.',
        id: 0,
    });
    await act('t1', 'characterEditor.greetingAdd', { text: 'Hello.', change: 'a2' });
    expect((await greetings('t1')).greetings).toMatchObject({ character: '', defaultId: 0 });
    expect(outcome(await act('t1', 'characterEditor.greetingAdd', { text: 'Hi.', change: 'a3' }))).toEqual({ same: 0 });
    const write = (id: number, from: string, to: string, change: string) => {
        const { field: _, ...payload } = typed(from, to, change);
        return act('t1', 'characterEditor.greetingWrite', { id, ...payload });
    };
    expect(outcome(await write(1, 'Hello.', 'Hi.', 'w1'))).toEqual({ same: 0 });
    expect(outcome(await write(1, 'Hello.', '', 'w2'))).toEqual({ blank: true });
    expect(outcome(await write(1, 'Hello.', 'Hello there.', 'w3'))).toEqual({ stored: 'Hello there.', id: 1 });
    await act('t1', 'characterEditor.greeting', { op: 'delete', id: 0, hash: 3 });
    expect(await list()).toEqual(['Hello there.']);
    expect(await edits('t1')).toMatchObject({ undo: ['greetings', 'greeting:1'] });
    await act('t1', 'characterEditor.undo', { field: 'greetings' });
    expect(await list()).toEqual(['Hi.', 'Hello there.']);
    expect((await greetings('t1')).greetings?.defaultId).toBe(2);
    await act('t1', 'characterEditor.undo', { field: 'greeting:1' });
    expect(await list()).toEqual(['Hi.', 'Hello.']);

    expect(rejected(await act('t1', 'characterEditor.showGreeting', { id: 1, hash: 6, order: 2 }))).toBeNull();
    expect(rejected(await act('t1', 'characterEditor.showGreeting', { id: 2, hash: 3, order: 1 }))).toBeNull();
    expect((await greetings('t1')).shown).toBe(1);
    expect(rejected(await act('t1', 'characterEditor.showGreeting', { id: 1, hash: 1, order: 3 }))).not.toBeNull();
});

test('a new character’s image is kept apart, and goes with it when the tab opens a character', async () => {
    const { act, card, image, images, editor } = withRogue();
    await act('t1', 'characterEditor.new', {});
    expect(await image('t1')).toEqual({ image: null });
    await act('t1', 'characterEditor.newParts', { crop: { x: 0, y: 0, width: 2, height: 3 } });
    await act('t1', 'characterEditor.newImage', {}, 'bard.png');
    expect(await image('t1')).toEqual({ image: 'data:bard.png' });
    expect(rejected(await act('t1', 'characterEditor.newImage', {}, 'broken.png'))).toBe('broken');
    expect(await image('t1')).toEqual({ image: 'data:bard.png' });
    expect((await card('t1')).card?.new?.crop).toBeNull();

    await act('t1', 'characterEditor.open', { character: ROGUE });
    expect(images.get('t1')).toBeNull();
    expect(await image('t1')).toEqual({ image: null });
    expect((await card('t1')).card).toMatchObject({ character: ROGUE, new: null });
    expect(await editor.feature.subject!(user, 't1')).toMatchObject({ key: `character:${ROGUE}` });
    expect(rejected(await act('t1', 'characterEditor.newImage', {}, 'bard.png'))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.removeNewImage', {}))).not.toBeNull();
});

test('creating a new character needs a name, makes it with its image, and the tab then edits it', async () => {
    const { act, card, images, created } = stand();
    expect(rejected(await act('t1', 'characterEditor.create', {}))).not.toBeNull();
    await act('t1', 'characterEditor.new', {});
    expect(rejected(await act('t1', 'characterEditor.create', {}))).toBe('Name is required');
    await act('t1', 'characterEditor.newParts', { name: 'Bard', world: 'broken' });
    await act('t1', 'characterEditor.newImage', {}, 'bard.png');
    expect(rejected(await act('t1', 'characterEditor.create', {}))).toBe('broken');
    expect((await card('t1')).card).toMatchObject({ character: '', name: 'Bard' });
    await act('t1', 'characterEditor.newParts', { world: null });
    const made = outcome(await act('t1', 'characterEditor.create', {}));
    expect(made).toEqual({ character: '100', missing: { tags: 0, lorebooks: [] } });
    expect(created).toEqual([{ made: 'Bard', image: 'data:bard.png' }]);
    expect((await card('t1')).card).toMatchObject({ character: '100', name: 'Bard', new: null });
    expect(images.get('t1')).toBeNull();
});

test('the names view is of the card the tab edits, as it is named now', async () => {
    const { editor, cards, act } = withRogue();
    const names = (session: string) =>
        editor.feature.views[NAMES_VIEW]!({ user, session, actsFor: session, device: null, chat: null });
    expect(await names('t1')).toEqual({ names: null });
    await act('t1', 'characterEditor.open', { character: ROGUE });
    expect(await names('t1')).toEqual({ names: { values: { '{{char}}': 'Rogue' } } });
    cards.get(ROGUE)!.name = 'Thief';
    expect(await names('t1')).toEqual({ names: { values: { '{{char}}': 'Thief' } } });
    expect(await names('t2')).toEqual({ names: null });
});

test('the field tab is the tab’s own', async () => {
    const { act, shownTab } = stand();
    expect(await shownTab('t1')).toEqual({ tab: null });
    await act('t1', 'characterEditor.showTab', { tab: 'scenario' });
    expect(await shownTab('t1')).toEqual({ tab: 'scenario' });
    expect(await shownTab('t2')).toEqual({ tab: null });
});
