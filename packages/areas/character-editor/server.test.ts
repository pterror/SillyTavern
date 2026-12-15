import { expect, test } from 'vite-plus/test';
import { CARD_VIEW, EDITS_VIEW } from './protocol.ts';
import type { CardValue, CardView, DraftChange, EditsView, Field } from './protocol.ts';
import { TYPING_RUN, characterEditorArea } from './server.ts';
import type { Ports, Written } from './server.ts';
import type { ActionContext, ActionResult, User } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };

// The one replacement that makes `to` of `from`: the part they don't share, between what starts and ends both.
const replacement = (from: string, to: string) => {
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from.at(-1 - end) === to.at(-1 - end)) end++;
    return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
};

// `src/draft-merge.js`'s, for texts each changed in one place.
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

// Characters by avatar, each with its fields and the history of their changes, as the store keeps them.
function stand() {
    const cards = new Map<string, { name: string; values: Partial<Record<Field, CardValue>> }>();
    const history: { id: string; avatar: string; field: Field; value: CardValue; session: string | null }[] = [];
    let next = 0;
    const valueOf = (avatar: string, field: Field) =>
        cards.get(avatar)?.values[field] ?? (field === 'talkativeness' ? null : '');
    // A write that isn't the editor's, kept without history.
    const overwrite = (avatar: string, field: Field, value: CardValue) => {
        cards.get(avatar)!.values[field] = value;
    };
    const ports: Ports = {
        readCard: async (_user, avatar) => {
            const card = cards.get(avatar);
            if (!card) return null;
            const values = Object.fromEntries(
                ['description', 'personality', 'talkativeness'].map((field) => [
                    field,
                    valueOf(avatar, field as Field),
                ]),
            );
            return { name: card.name, values: values as Record<Field, CardValue> };
        },
        edit: async (who, avatar, field, decide) => {
            if (!cards.has(avatar)) return 'missing';
            const current = valueOf(avatar, field);
            const decided = decide(current);
            if ('refused' in decided) return decided;
            const last = history.findLast((each) => each.avatar === avatar && each.field === field);
            const ends = last === undefined || JSON.stringify(last.value) === JSON.stringify(current);
            const previous = ends ? (last?.id ?? null) : null;
            if (JSON.stringify(decided.value) === JSON.stringify(current))
                return { change: null, previous, value: current };
            const id = String(next++);
            history.push({ id, avatar, field, value: decided.value, session: who.session });
            cards.get(avatar)!.values[field] = decided.value;
            const written: Written = { change: id, previous, value: decided.value };
            return ends && last !== undefined ? written : { ...written, before: current };
        },
        around: async (_user, avatar, field, to, from) => {
            const of = history.filter((each) => each.avatar === avatar && each.field === field);
            const after = of.find((each) => each.id === to);
            const at = of.findIndex((each) => each.id === from);
            if (!after || at < 0) return null;
            return { after: after.value, before: at === 0 ? '' : of[at - 1]!.value };
        },
        baseOf,
        mergeApart,
    };
    const editor = characterEditorArea(ports);
    const context = (session: string): ActionContext => ({
        user,
        session,
        actsFor: session,
        device: null,
        chat: null,
        upload: null,
    });
    const act = (session: string, type: string, payload: unknown): Promise<ActionResult> =>
        editor.area.actions[type]!(context(session), payload);
    const card = async (session: string) => (await editor.area.views[CARD_VIEW]!(context(session))) as CardView;
    const edits = async (session: string) => (await editor.area.views[EDITS_VIEW]!(context(session))) as EditsView;
    return { editor, cards, history, overwrite, act, card, edits };
}

const rejected = (result: ActionResult) => ('rejected' in result ? result.rejected : null);
const outcome = (result: ActionResult) => result.outcome;

// What a page sends for its text `to`, typed over `from` as one replacement of the part they don't share.
const typed = (from: string, to: string, change: string, field: Field = 'description') => {
    const one = replacement(from, to);
    const changes: DraftChange[] = [{ ...one, deleted: from.slice(one.from, one.to) }];
    return { field, text: to, changes, change };
};

const ROGUE = 'rogue.png';
const withRogue = () => {
    const s = stand();
    s.cards.set(ROGUE, { name: 'Rogue', values: { description: 'A rogue.' } });
    return s;
};

test('a tab opens a character: its card, its subject keyed by its avatar, gone once it is deleted', async () => {
    const { editor, cards, act, card, edits } = withRogue();
    expect(await card('t1')).toEqual({ card: null });
    expect(await editor.area.subject!(user, 't1')).toBeNull();
    expect(rejected(await act('t1', 'characterEditor.open', { character: 'nobody.png' }))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.open', { character: ROGUE }))).toBeNull();
    expect((await card('t1')).card).toMatchObject({
        avatar: ROGUE,
        name: 'Rogue',
        text: { description: 'A rogue.', personality: '' },
        values: { talkativeness: null },
    });
    expect(await edits('t1')).toEqual({ includes: {}, undo: [], redo: [] });
    expect(await editor.area.subject!(user, 't1')).toEqual({ name: 'Rogue', key: `character:${ROGUE}` });
    cards.get(ROGUE)!.name = 'Thief';
    expect(await editor.area.subject!(user, 't1')).toMatchObject({ name: 'Thief' });
    cards.delete(ROGUE);
    expect(await editor.area.subject!(user, 't1')).toBe('gone');
    expect(rejected(await act('t1', 'characterEditor.write', typed('A rogue.', 'A rogue!', 'e1')))).not.toBeNull();
});

test('a write over the stored text is stored with history, and names the edit it holds', async () => {
    const { act, card, edits, history } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    const result = await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'e1'));
    expect(outcome(result)).toEqual({ stored: 'A sly rogue.' });
    expect((await card('t1')).card?.text.description).toBe('A sly rogue.');
    expect(history.map((each) => [each.value, each.session])).toEqual([['A sly rogue.', 't1']]);
    expect(await edits('t1')).toEqual({ includes: { description: 'e1' }, undo: ['description'], redo: [] });
    expect(rejected(await act('t1', 'characterEditor.write', { ...typed('x', 'y', 'e2'), text: 'z' }))).not.toBeNull();
});

test('a write made against a stale text is laid over it when the edits are apart, else refused with it', async () => {
    const { act, card, edits } = withRogue();
    await act('t1', 'characterEditor.open', { character: ROGUE });
    await act('t2', 'characterEditor.open', { character: ROGUE });
    await act('t1', 'characterEditor.write', typed('A rogue.', 'A sly rogue.', 'a1'));

    // Tab 2 still had "A rogue.": its edit at the end is apart from tab 1's.
    const apart = await act('t2', 'characterEditor.write', typed('A rogue.', 'A rogue. Quick.', 'b1'));
    expect(outcome(apart)).toEqual({ stored: 'A sly rogue. Quick.' });
    expect((await edits('t2')).includes).toEqual({ description: 'b1' });

    // Tab 2 rewrites "rogue" that tab 1 changed too: refused, nothing stored, nothing lost.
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

    expect(rejected(await act('t2', 'characterEditor.redo', {}))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.undo', {}))).toBeNull();
    expect((await card('t1')).card?.text.description).toBe('A rogue. Quick.');
    expect(await edits('t1')).toMatchObject({ undo: [], redo: ['description'] });
    expect(rejected(await act('t1', 'characterEditor.undo', {}))).not.toBeNull();
    expect(rejected(await act('t1', 'characterEditor.redo', {}))).toBeNull();
    expect((await card('t1')).card?.text.description).toBe('A sly old rogue. Quick.');
    expect(await edits('t1')).toMatchObject({ undo: ['description'], redo: [] });

    // Another tab rewrote what the step wrote: the undo is refused and kept.
    await act('t2', 'characterEditor.write', typed('A sly old rogue. Quick.', 'A grey rogue. Quick.', 'b2'));
    expect(rejected(await act('t1', 'characterEditor.undo', {}))).not.toBeNull();
    expect((await edits('t1')).undo).toEqual(['description']);
    expect((await card('t1')).card?.text.description).toBe('A grey rogue. Quick.');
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
    // One field's undo leaves the others' steps.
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
    await act('t1', 'characterEditor.undo', {});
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
    await act('t1', 'characterEditor.undo', {});
    expect((await card('t1')).card?.values.talkativeness).toBeNull();
});
