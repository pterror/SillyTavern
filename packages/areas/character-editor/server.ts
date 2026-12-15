import * as v from 'valibot';
import { defineArea, entity, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, User, ViewContext } from '@st/server-ui';
import {
    CARD_VIEW,
    EDITS_VIEW,
    FIELDS,
    GREETINGS_VIEW,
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
    Part,
    SetOutcome,
    ValueField,
    WriteOutcome,
} from './protocol.ts';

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
    // The id of the greeting the character's pager shows, as the tab reads the setting `greeting`; null for none.
    shownGreeting(context: ViewContext, avatar: string): Promise<number | null>;
    // States the greeting the pager shows (`showGreeting` of src/tab-views.js); false when the greeting isn't the one
    // `hash` names.
    showGreeting(context: ActionContext, avatar: string, id: number, hash: number, order: number): Promise<boolean>;
    // Adds, deletes, moves or makes default a greeting (`changeGreetings` of src/endpoints/characters.js).
    changeGreetings(
        context: ActionContext,
        avatar: string,
        change: GreetingOp | { op: 'add'; text: string },
    ): Promise<GreetingChanged>;
    // `src/draft-merge.js`'s.
    baseOf(text: string, changes: DraftChange[]): string | null;
    mergeApart(base: string, current: string, saved: string): string | null;
};

// Writes to one field this close together (ms), each over the one before, are one undo step, as typing is.
export const TYPING_RUN = 1500;
// The most steps a tab keeps to undo, and to redo.
export const STEPS_KEPT = 200;

const cardValue = v.union([v.string(), v.number(), v.boolean(), v.null()]);
const part = v.union([v.picklist(FIELDS), v.pipe(v.string(), v.regex(/^greeting:\d+$/))]);
// The store history's changes `from` to `to`, each over the one before, made at `at` (ms) the latest; `before`: the
// value before them when the history can't give it (`Written.before`).
const step = v.object({
    field: part,
    from: v.string(),
    to: v.string(),
    at: v.number(),
    before: v.optional(cardValue),
});
type Step = v.InferOutput<typeof step>;

const editorState = v.object({
    subject: v.object({ character: v.pipe(v.string(), v.minLength(1)) }),
    undo: v.array(step),
    redo: v.array(step),
    includes: v.record(part, v.string()),
});
type EditorState = v.InferOutput<typeof editorState>;

const NOTHING_OPEN = 'This tab edits no character.';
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

    const readCard = async ({ user, session }: ViewContext): Promise<CardView> => {
        const avatar = state.get(session)?.subject.character;
        const record = avatar === undefined ? null : await ports.readCard(user, avatar);
        if (avatar === undefined || record === null) return { card: null };
        const text = Object.fromEntries(TEXT_FIELDS.map((field) => [field, String(record.values[field] ?? '')]));
        const values = Object.fromEntries(VALUE_FIELDS.map((field) => [field, record.values[field] ?? null]));
        return {
            card: entity(`${CARD_VIEW}:${avatar}`, {
                avatar,
                name: record.name,
                fav: record.fav,
                world: record.world,
                book: record.book,
                text: text as Card['text'],
                values: values as Card['values'],
            }),
        };
    };

    const readEdits = async ({ session }: ViewContext): Promise<EditsView> => {
        const now = state.get(session);
        return {
            includes: (now?.includes ?? {}) as EditsView['includes'],
            undo: newestFirst(now?.undo ?? []),
            redo: newestFirst(now?.redo ?? []),
        };
    };

    const readGreetings = async (context: ViewContext): Promise<GreetingsView> => {
        const avatar = state.get(context.session)?.subject.character;
        const model = avatar === undefined ? null : await ports.readGreetings(context.user, avatar);
        if (avatar === undefined || model === null) return { greetings: null, shown: null };
        const shown = await ports.shownGreeting(context, avatar);
        return { greetings: entity(`${GREETINGS_VIEW}:${avatar}`, { avatar, ...model }), shown };
    };

    const kept = (steps: Step[]) => steps.slice(-STEPS_KEPT);

    // A stored write as a step of the tab's: the step on top of `undo` when it continues its run of typing.
    const stepped = (now: EditorState, field: Part, written: Written, run: boolean): EditorState => {
        if (written.change === null) return now;
        const at = Date.now();
        const top = now.undo.at(-1);
        if (run && top?.field === field && written.previous === top.to && at - top.at < TYPING_RUN) {
            return { ...now, undo: [...now.undo.slice(0, -1), { ...top, to: written.change, at }], redo: [] };
        }
        const made: Step = {
            field,
            from: written.change,
            to: written.change,
            at,
            ...(written.before === undefined ? {} : { before: written.before }),
        };
        return { ...now, undo: kept([...now.undo, made]), redo: [] };
    };

    const opened = (session: string) => {
        const now = state.get(session);
        return now === null ? null : { now, avatar: now.subject.character };
    };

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
            const written = await ports.edit(who(context), open.avatar, field, (current) => {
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
            const next = stepped(open.now, field, written, true);
            state.set(context.session, { ...next, includes: { ...next.includes, [field]: change } });
            const id = greetingOfKey(field);
            const stored = String(written.value ?? '');
            const outcome: WriteOutcome | GreetingOutcome = id === null ? { stored } : { stored, id };
            return { changed: [EDITS_VIEW], own: [CARD_VIEW, GREETINGS_VIEW, EDITS_VIEW], outcome };
        });

    const set = (context: ActionContext, payload: { field: ValueField; value: CardValue; base: CardValue }) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const { field, value, base } = payload;
            const written = await ports.edit(who(context), open.avatar, field, (current) =>
                same(current, base) || same(current, value) ? { value } : { refused: current },
            );
            if (written === 'missing') return { rejected: GONE, changed: [CARD_VIEW] };
            if (refusedByRules(written)) return { rejected: GONE, changed: [] };
            if ('refused' in written) {
                const outcome: SetOutcome = { stale: written.refused };
                return { changed: [], own: [CARD_VIEW], outcome };
            }
            state.set(context.session, stepped(open.now, field, written, false));
            const outcome: SetOutcome = { stored: written.value };
            return { changed: [EDITS_VIEW], own: [CARD_VIEW, EDITS_VIEW], outcome };
        });

    // Lays the reverse of `taken`, the newest step of `from` (of `field`, when given), over the part as it is, and
    // moves it to `to` as the step that reverses it back.
    const reverse = (context: ActionContext, field: Part | undefined, from: 'undo' | 'redo') =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const steps = open.now[from];
            const at = steps.findLastIndex((each) => field === undefined || each.field === field);
            const nothing = from === 'undo' ? NOTHING_TO_UNDO : NOTHING_TO_REDO;
            if (at < 0) return { rejected: nothing, changed: [] };
            const taken = steps[at]!;
            const target = taken.field as Part;
            const without = { ...open.now, [from]: steps.toSpliced(at, 1) };
            const around = await ports.around(context.user, open.avatar, target, taken.to, taken.from);
            if (around === null) {
                state.set(context.session, without);
                return { rejected: HISTORY_GONE, changed: [EDITS_VIEW] };
            }
            const before = taken.before === undefined ? around.before : taken.before;
            const { after } = around;
            const written = await ports.edit(who(context), open.avatar, target, (current) => {
                if (isText(target)) {
                    const merged = ports.mergeApart(String(after ?? ''), String(current ?? ''), String(before ?? ''));
                    return merged === null ? { refused: current } : { value: merged };
                }
                return same(current, after) || same(current, before) ? { value: before } : { refused: current };
            });
            if (written === 'missing') return { rejected: GONE, changed: [CARD_VIEW] };
            if (written === 'gone') {
                state.set(context.session, without);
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
            state.set(context.session, { ...without, [other]: kept([...without[other], ...back]) });
            return { changed: [EDITS_VIEW], own: [CARD_VIEW, GREETINGS_VIEW, EDITS_VIEW] };
        });

    const area = defineArea({
        schemas: actions,
        views: { [CARD_VIEW]: readCard, [EDITS_VIEW]: readEdits, [GREETINGS_VIEW]: readGreetings },
        state,
        subject: async (user, session) => {
            const avatar = (await state.stored(user, session))?.subject.character;
            if (avatar === undefined) return null;
            const record = await ports.readCard(user, avatar);
            return record === null ? 'gone' : { name: record.name, key: keyOf(avatar) };
        },
        actions: {
            'characterEditor.open': (context, { character }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    if ((await ports.readCard(context.user, character)) === null)
                        return { rejected: GONE, changed: [] };
                    const now = state.get(context.session);
                    if (now?.subject.character !== character) {
                        state.set(context.session, { subject: { character }, undo: [], redo: [], includes: {} });
                    }
                    const views = [CARD_VIEW, EDITS_VIEW, GREETINGS_VIEW];
                    return { changed: views, opensViews: views };
                }),
            'characterEditor.write': (context, { field, ...payload }) => write(context, field, payload),
            'characterEditor.set': set,
            'characterEditor.undo': (context, { field }) => reverse(context, field as Part | undefined, 'undo'),
            'characterEditor.redo': (context, { field }) => reverse(context, field as Part | undefined, 'redo'),
            'characterEditor.greetingWrite': (context, { id, ...payload }) => write(context, greetingKey(id), payload),
            'characterEditor.greetingAdd': (context, { text, change }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const open = opened(context.session);
                    if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                    if (text === '') return { changed: [], outcome: { blank: true } satisfies GreetingOutcome };
                    const added = await ports.changeGreetings(context, open.avatar, { op: 'add', text });
                    if (!added.ok) {
                        if (added.same === undefined) return { rejected: added.reason, changed: [] };
                        return { changed: [], outcome: { same: added.same } satisfies GreetingOutcome };
                    }
                    if (added.id === undefined) return { rejected: GREETING_GONE, changed: [] };
                    const includes = { ...open.now.includes, [greetingKey(added.id)]: change };
                    state.set(context.session, { ...open.now, includes });
                    const outcome: GreetingOutcome = { stored: text, id: added.id };
                    return { changed: [EDITS_VIEW], own: [GREETINGS_VIEW, EDITS_VIEW], outcome };
                }),
            'characterEditor.greeting': async (context, op) => {
                const open = opened(context.session);
                if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                const done = await ports.changeGreetings(context, open.avatar, op);
                if (!done.ok) return { rejected: done.reason, changed: [], own: [GREETINGS_VIEW] };
                return { changed: [], own: [GREETINGS_VIEW] };
            },
            'characterEditor.showGreeting': async (context, { id, hash, order }) => {
                const open = opened(context.session);
                if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                if (!(await ports.showGreeting(context, open.avatar, id, hash, order)))
                    return { rejected: GREETING_GONE, changed: [GREETINGS_VIEW] };
                return { changed: [GREETINGS_VIEW] };
            },
        },
    });
    return { area, subjectKey: keyOf };
}
