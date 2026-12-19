import * as v from 'valibot';
import { defineArea, entity, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, User, ViewContext } from '@st/server-ui';
import {
    CARD_VIEW,
    EDITS_VIEW,
    FIELDS,
    GREETINGS_PART,
    GREETINGS_VIEW,
    IMAGE_VIEW,
    NEW_CHARACTER,
    TEXT_FIELDS,
    VALUE_FIELDS,
    actions,
    greetingKey,
    greetingOfKey,
    subjectKey as keyOf,
} from './protocol.ts';
import type {
    Card,
    CardValue,
    CardView,
    DraftChange,
    EditsView,
    Greeting,
    GreetingOp,
    GreetingOutcome,
    GreetingsView,
    ImageView,
    Part,
    SetOutcome,
    StepOutcome,
    ValueField,
    WriteOutcome,
} from './protocol.ts';
import { emptyCharacter, newCharacter, newCharacterPorts } from './new-character.ts';
import type { NewCharacter } from './new-character.ts';

export type Who = { user: User; session: string };

// What the store holds of a character for the editor: its name, each field's value (text fields as strings), and
// `Card`'s `fav`, `world` and `book`.
export type CardRecord = {
    name: string;
    values: Record<(typeof FIELDS)[number], CardValue>;
    fav: boolean;
    world: string | null;
    book: boolean;
};

// A write's result in the store. `change`: the store history's id for it, null when the field was the value already.
// `previous`: the field's change the value written over is, null when the history doesn't end there. `before`: then
// the value written over.
export type Written = { change: string | null; previous: string | null; value: CardValue; before?: CardValue };

// A write refused by the greeting rules (docs/design/greeting-ids.md): the greeting is gone, its text would be
// blank, or it would be the text of the greeting `same`.
export type GreetingRefusal = 'gone' | { blank: true } | { same: number };

// The outcome of a greeting change that isn't a write of its text: `id`, an added greeting's; `same`, the greeting
// whose text an added one would have.
export type GreetingChanged = { ok: true; id?: number } | { ok: false; reason: string; same?: number };

export type GreetingChange = GreetingOp | { op: 'add'; text: string; position?: number; expectedLength?: number };
// A card's greetings as `src/greeting-ops.js` changes them.
export type GreetingList = { greetings: { id: number; text: string }[]; defaultId: number | null; nextId: number };
// `id`: an added greeting's; `sameId`: the greeting whose text a change would give another.
export type GreetingListChanged =
    | { ok: true; list: GreetingList; id?: number }
    | { ok: false; reason: string; sameId?: number };
export type Ports = {
    // Read through the store; null when there is no such character.
    readCard(user: User, avatar: string): Promise<CardRecord | null>;
    // Writes the part (a card field or a greeting's text) as `decide` says from its value now, in the character's
    // write lane, with history whose actor is `who`'s session (`LibraryEngine.editCardField`, `writeGreeting`).
    edit(
        who: Who,
        avatar: string,
        part: Part,
        decide: (current: CardValue) => { value: CardValue } | { refused: CardValue },
    ): Promise<'missing' | GreetingRefusal | { refused: CardValue } | Written>;
    // The part's value as the history's change `to` made it, and before the change `from`; null when either is gone
    // (`LibraryEngine.cardFieldChange`, `greetingChange`).
    around(
        user: User,
        avatar: string,
        part: Part,
        to: string,
        from: string,
    ): Promise<{ before: CardValue; after: CardValue } | null>;
    // The character's greetings, read through the store; null when there is no such character.
    readGreetings(user: User, avatar: string): Promise<{ list: Greeting[]; defaultId: number | null } | null>;
    // The id of the greeting the tab's pager shows for the character, its view setting `char_info/greeting`; null for
    // none.
    shownGreeting(context: ViewContext, avatar: string): Promise<number | null>;
    // States the greeting the tab's pager shows (`showEditorGreeting` of src/tab-views.js), unless a
    // later move of the tab's is; false when the greeting isn't the one `hash` names.
    showGreeting(context: ActionContext, avatar: string, id: number, hash: number, order: number): Promise<boolean>;
    // Adds (after the others, or at `position` of a list `expectedLength` long), deletes, moves or makes default a
    // greeting (`changeGreetings` of src/endpoints/characters.js).
    changeGreetings(context: ActionContext, avatar: string, change: GreetingChange): Promise<GreetingChanged>;
    // `src/draft-merge.js`'s.
    baseOf(text: string, changes: DraftChange[]): string | null;
    mergeApart(base: string, current: string, saved: string): string | null;
    // `src/greeting-ops.js`'s, for a new character's greetings, which no store holds yet: a change applied to a list,
    // refused by the rules a card's greetings keep, and the hash a greeting's text is named by.
    changeGreetingList(list: GreetingList, change: GreetingChange): GreetingListChanged;
    hashGreeting(text: string): number;
    // A tab's new character's image, a data URL (null: none), kept with the tab apart from the area's state, which each
    // change of it stores whole.
    readImage(user: User, session: string): Promise<string | null>;
    writeImage(user: User, session: string, image: string | null): Promise<void>;
};

// What the area reads and writes of the character the tab edits: a stored one, or the tab's new one.
export type CharacterPorts = Pick<
    Ports,
    'readCard' | 'edit' | 'around' | 'readGreetings' | 'shownGreeting' | 'showGreeting' | 'changeGreetings'
>;

// Writes to one field this close together (ms), each over the one before, are one undo step, as typing is.
export const TYPING_RUN = 1500;
// The most steps a tab keeps to undo, and to redo.
export const STEPS_KEPT = 200;

const cardValue = v.union([v.string(), v.number(), v.boolean(), v.null()]);
const textPart = v.union([v.picklist(FIELDS), v.pipe(v.string(), v.regex(/^greeting:\d+$/))]);
const greetingId = v.number();
// The store history's changes `from` to `to`, each over the one before, made at `at` (ms) the latest; `before`: the
// value before them when the history can't give it (`Written.before`).
const textStep = v.object({
    field: textPart,
    from: v.string(),
    to: v.string(),
    at: v.number(),
    before: v.optional(cardValue),
});
// A change the tab made to the list of greetings, at `at` (ms): an add; a delete, with where the greeting was and
// whether it was the default; a move, with the greetings it was between before it (null past either end).
const listChange = v.variant('kind', [
    v.object({ kind: v.literal('added'), id: greetingId }),
    v.object({
        kind: v.literal('deleted'),
        id: greetingId,
        text: v.string(),
        position: v.number(),
        wasDefault: v.boolean(),
    }),
    v.object({
        kind: v.literal('moved'),
        id: greetingId,
        prev: v.nullable(greetingId),
        next: v.nullable(greetingId),
    }),
]);
type ListChange = v.InferOutput<typeof listChange>;
const listStep = v.object({ field: v.literal(GREETINGS_PART), at: v.number(), change: listChange });
const step = v.union([listStep, textStep]);
type Step = v.InferOutput<typeof step>;
type ListStep = v.InferOutput<typeof listStep>;

// `subject`: the character the tab edits, by its avatar, or the tab's new one.
const editorState = v.object({
    subject: v.union([v.object({ character: v.pipe(v.string(), v.minLength(1)) }), v.object({ new: newCharacter })]),
    undo: v.array(step),
    redo: v.array(step),
    includes: v.record(textPart, v.string()),
});
type EditorState = v.InferOutput<typeof editorState>;

const NOTHING_OPEN = 'This tab edits no character.';
const NOT_NEW = 'This tab edits no new character.';
const GONE = 'The character is gone.';
const GREETING_GONE = 'The greeting is gone.';
const MALFORMED = 'The changes don’t fit the text.';
const NOTHING_TO_UNDO = 'Nothing to undo.';
const NOTHING_TO_REDO = 'Nothing to redo.';
const CHANGED_SINCE = 'Changed elsewhere since.';
const HISTORY_GONE = 'That change is no longer in the history.';
const WOULD_BLANK = 'That would leave the greeting empty.';
const WOULD_DUPLICATE = 'That would give the greeting the text of another.';

const isText = (each: string) => greetingOfKey(each) !== null || (TEXT_FIELDS as readonly string[]).includes(each);
const same = (a: CardValue, b: CardValue) => JSON.stringify(a) === JSON.stringify(b);
const newestFirst = (steps: Step[]) => [...new Set(steps.toReversed().map((each) => each.field as Part))];
const refusedByRules = (written: unknown): written is GreetingRefusal =>
    written === 'gone' ||
    (typeof written === 'object' && written !== null && ('blank' in written || 'same' in written));

export function characterEditorArea(ports: Ports) {
    const state = sessionState<EditorState>('characterEditor', editorState);

    // A session's actions run one after another: each reads and changes its undo and redo as the one before left them.
    const lanes = new Map<string, Promise<unknown>>();
    const inLane = <T>(session: string, run: () => Promise<T>): Promise<T> => {
        const result = (lanes.get(session) ?? Promise.resolve()).then(run, run);
        const settled = result.catch(() => {});
        lanes.set(session, settled);
        void settled.then(() => {
            if (lanes.get(session) === settled) lanes.delete(session);
        });
        return result;
    };

    const who = (context: ActionContext): Who => ({ user: context.user, session: context.session });

    // The tab's new character, null when it edits a stored one or none.
    const newOf = (session: string): NewCharacter | null => {
        const subject = state.get(session)?.subject;
        return subject && 'new' in subject ? subject.new : null;
    };
    // Changes the tab's state as it is now: the ports of a new character change it as they write.
    const update = (session: string, change: (now: EditorState) => EditorState) => {
        const now = state.get(session);
        if (now) state.set(session, change(now));
    };
    const updateNew = (session: string, change: (now: NewCharacter) => NewCharacter) => {
        update(session, (now) => ('new' in now.subject ? { ...now, subject: { new: change(now.subject.new) } } : now));
    };
    // The ports of what the tab edits, and the avatar they name it by.
    const editing = (session: string): { avatar: string; ports: CharacterPorts } | null => {
        const subject = state.get(session)?.subject;
        if (!subject) return null;
        if ('character' in subject) return { avatar: subject.character, ports };
        const of = newCharacterPorts(
            ports,
            () => newOf(session)!,
            (next) => updateNew(session, () => next),
        );
        return { avatar: NEW_CHARACTER, ports: of };
    };

    const readCard = async ({ user, session }: ViewContext): Promise<CardView> => {
        const at = editing(session);
        const record = at === null ? null : await at.ports.readCard(user, at.avatar);
        if (at === null || record === null) return { card: null };
        const { avatar } = at;
        const text = Object.fromEntries(TEXT_FIELDS.map((field) => [field, String(record.values[field] ?? '')]));
        const values = Object.fromEntries(VALUE_FIELDS.map((field) => [field, record.values[field] ?? null]));
        const made = newOf(session);
        return {
            card: entity(`${CARD_VIEW}:${avatar === NEW_CHARACTER ? `new:${session}` : avatar}`, {
                avatar,
                name: record.name,
                fav: record.fav,
                world: record.world,
                book: record.book,
                text: text as Card['text'],
                values: values as Card['values'],
                new: made && { extraBooks: made.extraBooks, tags: made.tags, crop: made.crop },
            }),
        };
    };

    const readImage = async ({ user, session }: ViewContext): Promise<ImageView> => ({
        image: newOf(session) === null ? null : await ports.readImage(user, session),
    });

    const readEdits = async ({ session }: ViewContext): Promise<EditsView> => {
        const now = state.get(session);
        return {
            includes: (now?.includes ?? {}) as EditsView['includes'],
            undo: newestFirst(now?.undo ?? []),
            redo: newestFirst(now?.redo ?? []),
        };
    };

    const readGreetings = async (context: ViewContext): Promise<GreetingsView> => {
        const at = editing(context.session);
        const model = at === null ? null : await at.ports.readGreetings(context.user, at.avatar);
        if (at === null || model === null) return { greetings: null, shown: null };
        const { avatar } = at;
        const shown = await at.ports.shownGreeting(context, avatar);
        const key = avatar === NEW_CHARACTER ? `new:${context.session}` : avatar;
        return { greetings: entity(`${GREETINGS_VIEW}:${key}`, { avatar, ...model }), shown };
    };

    const kept = (steps: Step[]) => steps.slice(-STEPS_KEPT);
    // A new step of a part ends what it could redo, as a text field's own edit does; the other parts' redo stays.
    const redoWithout = (now: EditorState, field: Part) => now.redo.filter((each) => each.field !== field);

    // A stored write as a step of the tab's: the step on top of `undo` when it continues its run of typing.
    const stepped = (now: EditorState, field: Part, written: Written, run: boolean): EditorState => {
        if (written.change === null) return now;
        const at = Date.now();
        const top = now.undo.at(-1);
        const redo = redoWithout(now, field);
        const continues = top !== undefined && 'to' in top && top.field === field && written.previous === top.to;
        if (run && continues && at - top.at < TYPING_RUN) {
            return { ...now, undo: [...now.undo.slice(0, -1), { ...top, to: written.change, at }], redo };
        }
        const made: Step = {
            field: field as Exclude<Part, typeof GREETINGS_PART>,
            from: written.change,
            to: written.change,
            at,
            ...(written.before === undefined ? {} : { before: written.before }),
        };
        return { ...now, undo: kept([...now.undo, made]), redo };
    };
    const listStepped = (now: EditorState, change: ListChange): EditorState => {
        const made: ListStep = { field: GREETINGS_PART, at: Date.now(), change };
        return { ...now, undo: kept([...now.undo, made]), redo: redoWithout(now, GREETINGS_PART) };
    };

    const opened = (session: string) => {
        const now = state.get(session);
        const at = editing(session);
        return now === null || at === null ? null : { now, ...at };
    };
    // Of the views an action's writes change, those the area's state holds: a new character's, which the store doesn't.
    const ownState = (open: { avatar: string }, views: string[]) => (open.avatar === NEW_CHARACTER ? views : []);

    // Writes the text of `field` (a text field, or a greeting's) by the write protocol.
    const write = (
        context: ActionContext,
        field: Part,
        payload: { text: string; changes: DraftChange[]; change: string },
    ) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const { text, changes, change } = payload;
            const base = ports.baseOf(text, changes);
            if (base === null) return { rejected: MALFORMED, changed: [] };
            const written = await open.ports.edit(who(context), open.avatar, field, (current) => {
                const now = String(current ?? '');
                if (base === now) return { value: text };
                const merged = ports.mergeApart(base, now, text);
                return merged === null ? { refused: now } : { value: merged };
            });
            if (written === 'missing') return { rejected: GONE, changed: [CARD_VIEW] };
            if (written === 'gone') return { rejected: GREETING_GONE, changed: [] };
            if ('blank' in written || 'same' in written) return { changed: [], outcome: written };
            if ('refused' in written) {
                const outcome: WriteOutcome = { stale: String(written.refused ?? '') };
                return { changed: [], own: [CARD_VIEW, GREETINGS_VIEW], outcome };
            }
            update(context.session, (now) => {
                const next = stepped(now, field, written, true);
                return { ...next, includes: { ...next.includes, [field]: change } };
            });
            const id = greetingOfKey(field);
            const stored = String(written.value ?? '');
            const outcome: WriteOutcome | GreetingOutcome = id === null ? { stored } : { stored, id };
            const views = [CARD_VIEW, GREETINGS_VIEW];
            return { changed: [EDITS_VIEW, ...ownState(open, views)], own: [...views, EDITS_VIEW], outcome };
        });

    const set = (context: ActionContext, payload: { field: ValueField; value: CardValue; base: CardValue }) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const { field, value, base } = payload;
            const written = await open.ports.edit(who(context), open.avatar, field, (current) =>
                same(current, base) || same(current, value) ? { value } : { refused: current },
            );
            if (written === 'missing') return { rejected: GONE, changed: [CARD_VIEW] };
            if (refusedByRules(written)) return { rejected: GONE, changed: [] };
            if ('refused' in written) {
                const outcome: SetOutcome = { stale: written.refused };
                return { changed: [], own: [CARD_VIEW], outcome };
            }
            update(context.session, (now) => stepped(now, field, written, false));
            const outcome: SetOutcome = { stored: written.value };
            return { changed: [EDITS_VIEW, ...ownState(open, [CARD_VIEW])], own: [CARD_VIEW, EDITS_VIEW], outcome };
        });

    // Where the greeting `id` is in `list`, with the greetings before and after it (null past either end).
    const placeOf = (list: Greeting[], id: number) => {
        const at = list.findIndex((each) => each.id === id);
        return { at, prev: list[at - 1]?.id ?? null, next: list[at + 1]?.id ?? null };
    };

    // Makes the reverse of a change to the list of greetings: what the reverse changed, as a change it can be reversed
    // by in turn, and the greeting to show; else why it can't be, and whether the change can never be reversed now.
    const reverseList = async (
        context: ActionContext,
        edited: { avatar: string; ports: CharacterPorts },
        change: ListChange,
    ): Promise<{ done: ListChange; show: number | null } | { rejected: string; drop: boolean }> => {
        const read = await edited.ports.readGreetings(context.user, edited.avatar);
        if (read === null) return { rejected: GONE, drop: false };
        const { list, defaultId } = read;
        const hashOf = (id: number) => list.find((each) => each.id === id)?.hash;
        const refused = (result: GreetingChanged) => ({
            rejected: result.ok ? GREETING_GONE : result.reason,
            drop: false,
        });
        if (change.kind === 'deleted') {
            const position = Math.min(change.position, list.length);
            const added = await edited.ports.changeGreetings(context, edited.avatar, {
                op: 'add',
                text: change.text,
                position,
                expectedLength: list.length,
            });
            if (!added.ok) return { rejected: added.same === undefined ? added.reason : WOULD_DUPLICATE, drop: false };
            if (added.id === undefined) return refused(added);
            if (change.wasDefault) {
                const hash = (await edited.ports.readGreetings(context.user, edited.avatar))?.list.find(
                    (g) => g.id === added.id,
                )?.hash;
                if (hash !== undefined)
                    await edited.ports.changeGreetings(context, edited.avatar, { op: 'default', id: added.id, hash });
            }
            return { done: { kind: 'added', id: added.id }, show: added.id };
        }
        const place = placeOf(list, change.id);
        const hash = hashOf(change.id);
        if (place.at < 0 || hash === undefined) return { rejected: GREETING_GONE, drop: true };
        if (change.kind === 'added') {
            const deleted = await edited.ports.changeGreetings(context, edited.avatar, {
                op: 'delete',
                id: change.id,
                hash,
            });
            if (!deleted.ok) return refused(deleted);
            const { id } = change;
            const done: ListChange = {
                kind: 'deleted',
                id,
                text: list[place.at]!.text,
                position: place.at,
                wasDefault: defaultId === id,
            };
            return { done, show: place.next ?? place.prev };
        }
        // Back before the greeting that was after it, else after the one that was before it.
        const beside = [
            { side: 'before', target: change.next },
            { side: 'after', target: change.prev },
        ] as const;
        const back = beside.find(
            ({ target }) => target !== null && target !== change.id && hashOf(target) !== undefined,
        );
        if (!back) return { rejected: CHANGED_SINCE, drop: false };
        const target = back.target!;
        const moved = await edited.ports.changeGreetings(context, edited.avatar, {
            op: 'move',
            id: change.id,
            hash,
            side: back.side,
            target,
            targetHash: hashOf(target)!,
        });
        if (!moved.ok) return refused(moved);
        return { done: { kind: 'moved', id: change.id, prev: place.prev, next: place.next }, show: change.id };
    };

    // Reverses the newest step of the list of greetings in `from`, and moves it to the other as the step that reverses
    // it back. A delete undone adds the greeting under a new id, which the list's other steps then name it by.
    const reverseListStep = async (context: ActionContext, from: 'undo' | 'redo'): Promise<ActionResult> => {
        const open = opened(context.session);
        if (!open) return { rejected: NOTHING_OPEN, changed: [] };
        const steps = open.now[from];
        const at = steps.findLastIndex((each) => each.field === GREETINGS_PART);
        if (at < 0) return { rejected: from === 'undo' ? NOTHING_TO_UNDO : NOTHING_TO_REDO, changed: [] };
        const taken = steps[at] as ListStep;
        // The ports change no step: `at` still names it once they have written.
        const without = (now: EditorState): EditorState => ({ ...now, [from]: now[from].toSpliced(at, 1) });
        const reversed = await reverseList(context, open, taken.change);
        if ('rejected' in reversed) {
            if (reversed.drop) update(context.session, without);
            return { rejected: reversed.rejected, changed: reversed.drop ? [EDITS_VIEW] : [], own: [GREETINGS_VIEW] };
        }
        const { done, show } = reversed;
        const renamed = (each: Step): Step => {
            if (!('change' in each) || taken.change.kind !== 'deleted' || done.kind !== 'added') return each;
            const was = taken.change.id;
            const of = (id: number) => (id === was ? done.id : id);
            const change = each.change;
            if (change.kind === 'moved') {
                const prev = change.prev === null ? null : of(change.prev);
                const next = change.next === null ? null : of(change.next);
                return { ...each, change: { ...change, id: of(change.id), prev, next } };
            }
            return { ...each, change: { ...change, id: of(change.id) } };
        };
        const other = from === 'undo' ? 'redo' : 'undo';
        const back: ListStep = { field: GREETINGS_PART, at: Date.now(), change: done };
        update(context.session, (now) => {
            const left = without(now);
            return { ...left, [from]: left[from].map(renamed), [other]: kept([...left[other].map(renamed), back]) };
        });
        const outcome: StepOutcome = show === null ? undefined : { show };
        return {
            changed: [EDITS_VIEW, ...ownState(open, [GREETINGS_VIEW])],
            own: [GREETINGS_VIEW, EDITS_VIEW],
            outcome,
        };
    };

    // Lays the reverse of `taken`, the newest step of `field` in `from`, over the part as it is, and moves it to the
    // other as the step that reverses it back.
    const reverse = (context: ActionContext, field: Part, from: 'undo' | 'redo') =>
        inLane(context.session, async (): Promise<ActionResult> => {
            if (field === GREETINGS_PART) return reverseListStep(context, from);
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const steps = open.now[from];
            const at = steps.findLastIndex((each) => each.field === field);
            const nothing = from === 'undo' ? NOTHING_TO_UNDO : NOTHING_TO_REDO;
            if (at < 0) return { rejected: nothing, changed: [] };
            const taken = steps[at] as v.InferOutput<typeof textStep>;
            const target = taken.field as Part;
            const without = (now: EditorState): EditorState => ({ ...now, [from]: now[from].toSpliced(at, 1) });
            const around = await open.ports.around(context.user, open.avatar, target, taken.to, taken.from);
            if (around === null) {
                update(context.session, without);
                return { rejected: HISTORY_GONE, changed: [EDITS_VIEW] };
            }
            const before = taken.before === undefined ? around.before : taken.before;
            const { after } = around;
            const written = await open.ports.edit(who(context), open.avatar, target, (current) => {
                if (isText(target)) {
                    const merged = ports.mergeApart(String(after ?? ''), String(current ?? ''), String(before ?? ''));
                    return merged === null ? { refused: current } : { value: merged };
                }
                return same(current, after) || same(current, before) ? { value: before } : { refused: current };
            });
            if (written === 'missing') return { rejected: GONE, changed: [CARD_VIEW] };
            if (written === 'gone') {
                update(context.session, without);
                return { rejected: GREETING_GONE, changed: [EDITS_VIEW] };
            }
            if ('blank' in written) return { rejected: WOULD_BLANK, changed: [] };
            if ('same' in written) return { rejected: WOULD_DUPLICATE, changed: [] };
            if ('refused' in written) return { rejected: CHANGED_SINCE, changed: [] };
            const other = from === 'undo' ? 'redo' : 'undo';
            const back: Step[] =
                written.change === null
                    ? []
                    : [
                          {
                              field: taken.field,
                              from: written.change,
                              to: written.change,
                              at: Date.now(),
                              ...(written.before === undefined ? {} : { before: written.before }),
                          },
                      ];
            update(context.session, (now) => {
                const left = without(now);
                return { ...left, [other]: kept([...left[other], ...back]) };
            });
            const views = [CARD_VIEW, GREETINGS_VIEW];
            return { changed: [EDITS_VIEW, ...ownState(open, views)], own: [...views, EDITS_VIEW] };
        });

    // Sets the tab's new character's parts given.
    const setParts = (context: ActionContext, parts: v.InferOutput<(typeof actions)['characterEditor.newParts']>) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            if (newOf(context.session) === null) return { rejected: NOT_NEW, changed: [] };
            const given = Object.fromEntries(Object.entries(parts).filter(([, value]) => value !== undefined));
            updateNew(context.session, (now) => ({ ...now, ...given }));
            return { changed: [CARD_VIEW] };
        });

    const allViews = [CARD_VIEW, EDITS_VIEW, GREETINGS_VIEW, IMAGE_VIEW];
    // Starts the tab on `subject`, forgetting what it edited and its steps; a new character's image goes with it.
    const start = async (context: ActionContext, subject: EditorState['subject']) => {
        const had = newOf(context.session) !== null;
        state.set(context.session, { subject, undo: [], redo: [], includes: {} });
        if (had) await ports.writeImage(context.user, context.session, null);
    };

    const area = defineArea({
        schemas: actions,
        views: {
            [CARD_VIEW]: readCard,
            [EDITS_VIEW]: readEdits,
            [GREETINGS_VIEW]: readGreetings,
            [IMAGE_VIEW]: readImage,
        },
        state,
        subject: async (user, session) => {
            const subject = (await state.stored(user, session))?.subject;
            if (subject === undefined) return null;
            // No key: no open finds the tab by it, as it is the tab's own.
            if ('new' in subject) return { name: subject.new.name };
            const avatar = subject.character;
            const record = await ports.readCard(user, avatar);
            return record === null ? 'gone' : { name: record.name, key: keyOf(avatar) };
        },
        actions: {
            'characterEditor.open': (context, { character }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    if ((await ports.readCard(context.user, character)) === null)
                        return { rejected: GONE, changed: [] };
                    const subject = state.get(context.session)?.subject;
                    if (!subject || !('character' in subject) || subject.character !== character) {
                        await start(context, { character });
                    }
                    return { changed: allViews, opensViews: allViews };
                }),
            'characterEditor.new': (context) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    await start(context, { new: emptyCharacter() });
                    return { changed: allViews, opensViews: allViews };
                }),
            'characterEditor.newParts': setParts,
            'characterEditor.newImage': (context, { image }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    if (newOf(context.session) === null) return { rejected: NOT_NEW, changed: [] };
                    await ports.writeImage(context.user, context.session, image);
                    updateNew(context.session, (now) => ({ ...now, crop: null }));
                    return { changed: [IMAGE_VIEW, CARD_VIEW] };
                }),
            'characterEditor.write': (context, { field, ...payload }) => write(context, field, payload),
            'characterEditor.set': set,
            'characterEditor.undo': (context, { field }) => reverse(context, field as Part, 'undo'),
            'characterEditor.redo': (context, { field }) => reverse(context, field as Part, 'redo'),
            'characterEditor.greetingWrite': (context, { id, ...payload }) => write(context, greetingKey(id), payload),
            'characterEditor.greetingAdd': (context, { text, change }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const open = opened(context.session);
                    if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                    if (text === '') return { changed: [], outcome: { blank: true } satisfies GreetingOutcome };
                    const added = await open.ports.changeGreetings(context, open.avatar, { op: 'add', text });
                    if (!added.ok) {
                        if (added.same === undefined) return { rejected: added.reason, changed: [] };
                        return { changed: [], outcome: { same: added.same } satisfies GreetingOutcome };
                    }
                    if (added.id === undefined) return { rejected: GREETING_GONE, changed: [] };
                    const id = added.id;
                    update(context.session, (now) => {
                        const includes = { ...now.includes, [greetingKey(id)]: change };
                        return listStepped({ ...now, includes }, { kind: 'added', id });
                    });
                    const outcome: GreetingOutcome = { stored: text, id };
                    return {
                        changed: [EDITS_VIEW, ...ownState(open, [GREETINGS_VIEW])],
                        own: [GREETINGS_VIEW, EDITS_VIEW],
                        outcome,
                    };
                }),
            'characterEditor.greeting': (context, op) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const open = opened(context.session);
                    if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                    const read =
                        op.op === 'delete' || op.op === 'move'
                            ? await open.ports.readGreetings(context.user, open.avatar)
                            : null;
                    const done = await open.ports.changeGreetings(context, open.avatar, op);
                    if (!done.ok) return { rejected: done.reason, changed: [], own: [GREETINGS_VIEW] };
                    const ownChanged = ownState(open, [GREETINGS_VIEW]);
                    const place = read && placeOf(read.list, op.id);
                    if (!read || !place || place.at < 0) return { changed: ownChanged, own: [GREETINGS_VIEW] };
                    const change: ListChange =
                        op.op === 'move'
                            ? { kind: 'moved', id: op.id, prev: place.prev, next: place.next }
                            : {
                                  kind: 'deleted',
                                  id: op.id,
                                  text: read.list[place.at]!.text,
                                  position: place.at,
                                  wasDefault: read.defaultId === op.id,
                              };
                    update(context.session, (now) => listStepped(now, change));
                    return { changed: [EDITS_VIEW, ...ownChanged], own: [GREETINGS_VIEW, EDITS_VIEW] };
                }),
            // In the tab's lane: `ports.showGreeting` reads the tab's latest move before stating this one.
            'characterEditor.showGreeting': (context, { id, hash, order }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const open = opened(context.session);
                    if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                    if (!(await open.ports.showGreeting(context, open.avatar, id, hash, order)))
                        return { rejected: GREETING_GONE, changed: [GREETINGS_VIEW] };
                    return { changed: [GREETINGS_VIEW] };
                }),
        },
    });
    return { area, subjectKey: keyOf };
}
