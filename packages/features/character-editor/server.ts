import * as v from 'valibot';
import { Refused, defineFeature, entity, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User, ViewContext } from '@st/server-ui';
import type { Avatar } from '@st/protocol';
import { openEdit, sharedDocuments, textStepOf } from '@st/server-ui/documents';
import type { DocumentPorts, ReverseReason, RuleRefusal, Written } from '@st/server-ui/documents';
import type { DocumentCancel, DocumentWrite } from '@st/protocol/documents';
import type { Data } from '@st/protocol/text';
import type { NameValues } from '@st/protocol/voice';
import {
    CARD_VIEW,
    EDITS_VIEW,
    FIELDS,
    GREETINGS_PART,
    GREETINGS_VIEW,
    IMAGE_VIEW,
    NAMES_VIEW,
    NEW_CHARACTER,
    TAB_VIEW,
    TEXT_FIELDS,
    VALUE_FIELDS,
    actions,
    greetingKey,
    greetingOfKey,
    queries,
    subjectKey as keyOf,
} from './protocol.ts';
import type {
    Card,
    CardValue,
    CardView,
    Counts,
    Created,
    DraftChange,
    EditCanceled,
    EditsView,
    Greeting,
    GreetingOp,
    GreetingOutcome,
    GreetingsView,
    ImageView,
    Lorebook,
    NamesView,
    Part,
    SetOutcome,
    StepOutcome,
    TabView,
    ValueField,
    WriteOutcome,
} from './protocol.ts';
import { emptyCharacter, newCharacter, newCharacterPorts } from './new-character.ts';
import type { NewCharacter } from './new-character.ts';

export type Who = { user: User; session: string };

// A character as the editor reads it from the store. Text field values are strings; the others as in `Card`.
export type CardRecord = {
    picture: Avatar | null;
    name: string;
    values: Record<(typeof FIELDS)[number], CardValue>;
    fav: boolean;
    lorebook: { id: string; name: string } | null;
    extraBooks: { id: string; name: string }[];
    hasSource: boolean;
};

export type { NewCharacter } from './new-character.ts';
export type { Written } from '@st/server-ui/documents';
export { STEPS_KEPT, TYPING_RUN } from '@st/server-ui/documents';

// Write refused by the greeting rules: the greeting is gone, the text is blank, or it
// duplicates greeting `same`.
export type GreetingRefusal = RuleRefusal;

// Outcome of a greeting change other than a text write. `id`: the added greeting's. `same`: the greeting an add would
// duplicate.
export type GreetingChanged = { ok: true; id?: number } | { ok: false; reason: string; same?: number };

export type GreetingChange = GreetingOp | { op: 'add'; text: string; position?: number; expectedLength?: number };
// A card's greetings in the shape `src/greeting-ops.js` takes.
export type GreetingList = { greetings: { id: number; text: string }[]; defaultId: number | null; nextId: number };
// `id`: the added greeting's. `sameId`: the greeting a change would duplicate.
export type GreetingListChanged =
    | { ok: true; list: GreetingList; id?: number }
    | { ok: false; reason: string; sameId?: number };
export type Ports = {
    // Reads through the store; null if the character doesn't exist.
    readCard(user: User, character: string): Promise<CardRecord | null>;
    // Writes the part (card field or greeting text) with the value `decide` returns from the current one, in the
    // character's write lane, recording `who`'s session as the history actor (`LibraryEngine.editCardField`,
    // `writeGreeting`).
    edit(
        who: Who,
        character: string,
        part: Part,
        decide: (current: CardValue) => { value: CardValue } | { refused: CardValue },
    ): Promise<'missing' | GreetingRefusal | { refused: CardValue } | Written>;
    // The part's value after history change `to` and before change `from`; null if either is gone
    // (`LibraryEngine.cardFieldChange`, `greetingChange`).
    around(
        user: User,
        character: string,
        part: Part,
        to: string,
        from: string,
    ): Promise<{ before: CardValue; after: CardValue } | null>;
    // Reads through the store; null if the character doesn't exist.
    readGreetings(user: User, character: string): Promise<{ list: Greeting[]; defaultId: number | null } | null>;
    // Id of the greeting the tab's pager shows (view setting `char_info/greeting`); null for none.
    shownGreeting(context: ViewContext, character: string): Promise<number | null>;
    // Sets the greeting the tab's pager shows (`showEditorGreeting` in src/tab-views.js), unless a later-`order` move
    // is already stored. False if `hash` doesn't match the greeting.
    showGreeting(context: ActionContext, character: string, id: number, hash: number, order: number): Promise<boolean>;
    // Adds (appended, or at `position` in a list of `expectedLength`), deletes, moves or sets the default greeting
    // (`changeGreetings` in src/endpoints/characters.js).
    changeGreetings(context: ActionContext, character: string, change: GreetingChange): Promise<GreetingChanged>;
    // From `src/draft-merge.js`.
    baseOf(text: string, changes: DraftChange[]): string | null;
    mergeApart(base: string, current: string, saved: string): string | null;
    // From `src/greeting-ops.js`, for a new character's greetings, which aren't in the store yet: applies a change to
    // a list under the card greeting rules, and hashes greeting text.
    changeGreetingList(list: GreetingList, change: GreetingChange): GreetingListChanged;
    hashGreeting(text: string): number;
    // A tab's new character image as a data URL (null: none). Stored apart from the feature state because every state
    // change rewrites that state whole.
    readImage(user: User, session: string): Promise<string | null>;
    writeImage(user: User, session: string, image: string | null): Promise<void>;
    // The uploaded image as a data URL, in a format a character's picture can have.
    imageOf(upload: Upload): Promise<string | { refused: string }>;
    // Makes a character of it. `image`: a data URL.
    create(context: ActionContext, made: NewCharacter, image: string | null): Promise<Created | { refused: string }>;
    // Null if the character doesn't exist.
    counts(user: User, tab: ViewContext | null, character: string): Promise<Counts | null>;
    // What the names in the texts of the character's card stand for, as the texts feature's `namesOf` tells them for
    // the card's scope. Reads through the store, so that the view follows a rename.
    names(context: ViewContext, character: string): Promise<NameValues>;
    // The view setting `char_info/tab` as resolved for the tab.
    shownTab(context: ViewContext): Promise<string | null>;
    showTab(context: ActionContext, tab: string): Promise<void>;
};

// Ports for the character a tab edits; implemented by the store, or by `newCharacterPorts` for a new character.
export type CharacterPorts = Pick<
    Ports,
    'readCard' | 'edit' | 'around' | 'readGreetings' | 'shownGreeting' | 'showGreeting' | 'changeGreetings'
>;

const textPart = v.union([v.picklist(FIELDS), v.pipe(v.string(), v.regex(/^greeting:\d+$/))]);
const greetingId = v.number();
const textStep = textStepOf(textPart);
// A change to the greeting list: an add; a delete, with its position and whether it was the default; a move, with its
// former neighbors (null past either end).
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

// `subject`: a stored character by id, or the tab's new character.
const editorState = v.object({
    subject: v.union([v.object({ character: v.pipe(v.string(), v.minLength(1)) }), v.object({ new: newCharacter })]),
    undo: v.array(step),
    redo: v.array(step),
    includes: v.record(textPart, v.string()),
    // Missing in what was stored before editing could be canceled, as is `typedName`.
    edits: v.optional(v.record(textPart, openEdit)),
    typedName: v.optional(v.nullable(v.string())),
});
type EditorState = v.InferOutput<typeof editorState>;

const NOTHING_OPEN = 'This tab edits no character.';
const NOT_NEW = 'This tab edits no new character.';
const GONE = 'The character is gone.';
const NAME_NEEDED = 'Name is required';
const GREETING_GONE = 'The greeting is gone.';
const MALFORMED = 'The changes don’t fit the text.';
const NOTHING_TO_UNDO = 'Nothing to undo.';
const NOTHING_TO_REDO = 'Nothing to redo.';
const CHANGED_SINCE = 'Changed elsewhere since.';
const HISTORY_GONE = 'That change is no longer in the history.';
const WOULD_BLANK = 'That would leave the greeting empty.';
const WOULD_DUPLICATE = 'That would give the greeting the text of another.';

const isText = (each: string) => greetingOfKey(each) !== null || (TEXT_FIELDS as readonly string[]).includes(each);

// Wording of a reversal's refusal, by reason.
const REVERSE_REFUSED: Record<Exclude<ReverseReason, 'nothing'>, string> = {
    missing: GONE,
    gone: GREETING_GONE,
    history: HISTORY_GONE,
    blank: WOULD_BLANK,
    same: WOULD_DUPLICATE,
    changed: CHANGED_SINCE,
};

export function characterEditorFeature(ports: Ports) {
    const state = sessionState<EditorState>('characterEditor', editorState);
    const documents = sharedDocuments<ListStep>({
        baseOf: (text, changes) => ports.baseOf(text, changes),
        mergeApart: (base, current, saved) => ports.mergeApart(base, current, saved),
        isText,
        read: (session) => state.get(session),
        update: (session, change) => update(session, (now) => ({ ...now, ...change(now) }) as EditorState),
    });
    const { inLane } = documents;

    const who = (context: ActionContext): Who => ({ user: context.user, session: context.session });

    // Null unless the tab edits a new character.
    const newOf = (session: string): NewCharacter | null => {
        const subject = state.get(session)?.subject;
        return subject && 'new' in subject ? subject.new : null;
    };
    // Reads the state at call time: a new character's ports write to it too.
    const update = (session: string, change: (now: EditorState) => EditorState) => {
        const now = state.get(session);
        if (now) state.set(session, change(now));
    };
    const updateNew = (session: string, change: (now: NewCharacter) => NewCharacter) => {
        update(session, (now) => ('new' in now.subject ? { ...now, subject: { new: change(now.subject.new) } } : now));
    };
    // Ports and id for what the tab edits; the id is `NEW_CHARACTER` for a new character.
    const editing = (session: string): { character: string; ports: CharacterPorts } | null => {
        const subject = state.get(session)?.subject;
        if (!subject) return null;
        if ('character' in subject) return { character: subject.character, ports };
        const of = newCharacterPorts(
            ports,
            () => newOf(session)!,
            (next) => updateNew(session, () => next),
        );
        return { character: NEW_CHARACTER, ports: of };
    };

    const readCard = async ({ user, session }: ViewContext): Promise<CardView> => {
        const at = editing(session);
        const record = at === null ? null : await at.ports.readCard(user, at.character);
        if (at === null || record === null) return { card: null };
        const { character } = at;
        const text = Object.fromEntries(TEXT_FIELDS.map((field) => [field, String(record.values[field] ?? '')]));
        const values = Object.fromEntries(VALUE_FIELDS.map((field) => [field, record.values[field] ?? null]));
        const made = newOf(session);
        return {
            card: entity(`${CARD_VIEW}:${character === NEW_CHARACTER ? `new:${session}` : character}`, {
                character,
                picture: record.picture,
                name: record.name as Data,
                fav: record.fav,
                lorebook: record.lorebook as Lorebook | null,
                extraBooks: record.extraBooks as Lorebook[],
                hasSource: record.hasSource,
                text: text as Card['text'],
                values: values as Card['values'],
                new: made && {
                    world: made.world as Data | null,
                    extraBooks: made.extraBooks as Data[],
                    tags: made.tags,
                    tagUses: made.tagUses ?? {},
                    crop: made.crop,
                },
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
            undo: documents.newestFirst(now?.undo ?? []) as Part[],
            redo: documents.newestFirst(now?.redo ?? []) as Part[],
            typedName: now?.typedName ?? null,
        };
    };

    const readGreetings = async (context: ViewContext): Promise<GreetingsView> => {
        const at = editing(context.session);
        const model = at === null ? null : await at.ports.readGreetings(context.user, at.character);
        if (at === null || model === null) return { greetings: null, shown: null };
        const { character } = at;
        const shown = await at.ports.shownGreeting(context, character);
        const key = character === NEW_CHARACTER ? `new:${context.session}` : character;
        return { greetings: entity(`${GREETINGS_VIEW}:${key}`, { character, ...model }), shown };
    };

    const listStepped = (now: EditorState, change: ListChange): EditorState =>
        documents.stepped(now, { field: GREETINGS_PART, at: Date.now(), change }) as EditorState;

    const opened = (session: string) => {
        const now = state.get(session);
        const at = editing(session);
        return now === null || at === null ? null : { now, ...at };
    };
    // Views whose data lives in feature state rather than the store: all of them for a new character, none otherwise.
    const ownState = (open: { character: string }, views: string[]) => (open.character === NEW_CHARACTER ? views : []);
    // The shared documents' view of what the tab edits.
    const partsOf = (context: ActionContext, open: { character: string; ports: CharacterPorts }): DocumentPorts => ({
        edit: (part, decide) => open.ports.edit(who(context), open.character, part as Part, decide),
        around: (part, to, from) => open.ports.around(context.user, open.character, part as Part, to, from),
    });

    // Writes a text field or greeting text by the write protocol (`characterEditor.write`).
    const write = (context: ActionContext, field: Part, payload: DocumentWrite) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const written = await documents.write(context.session, partsOf(context, open), field, payload);
            if ('rejected' in written) {
                if (written.rejected === 'missing') return { rejected: GONE, changed: [CARD_VIEW] };
                return { rejected: written.rejected === 'gone' ? GREETING_GONE : MALFORMED, changed: [] };
            }
            const { outcome } = written;
            if ('blank' in outcome || 'same' in outcome) return { changed: [], outcome };
            if ('stale' in outcome) return { changed: [], own: [CARD_VIEW, GREETINGS_VIEW], outcome };
            const id = greetingOfKey(field);
            const stored: WriteOutcome | GreetingOutcome = id === null ? outcome : { ...outcome, id };
            const views = [CARD_VIEW, GREETINGS_VIEW];
            return { changed: [EDITS_VIEW, ...ownState(open, views)], own: [...views, EDITS_VIEW], outcome: stored };
        });

    const set = (context: ActionContext, payload: { field: ValueField; value: CardValue; base: CardValue }) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const { field, value, base } = payload;
            const done = await documents.set(context.session, partsOf(context, open), field, value, base);
            if ('rejected' in done) return { rejected: GONE, changed: done.rejected === 'missing' ? [CARD_VIEW] : [] };
            if ('stale' in done) return { changed: [], own: [CARD_VIEW], outcome: done satisfies SetOutcome };
            const outcome: SetOutcome = done;
            return { changed: [EDITS_VIEW, ...ownState(open, [CARD_VIEW])], own: [CARD_VIEW, EDITS_VIEW], outcome };
        });

    // Index of greeting `id` in `list` (-1 if absent), with its neighbors' ids (null past either end).
    const placeOf = (list: Greeting[], id: number) => {
        const at = list.findIndex((each) => each.id === id);
        return { at, prev: list[at - 1]?.id ?? null, next: list[at + 1]?.id ?? null };
    };

    // Applies the inverse of a greeting list change. Returns the inverse as a `ListChange` (so it can be reversed in
    // turn) and the greeting to show; or the rejection, with `drop` set if the step can never be reversed now.
    const reverseList = async (
        context: ActionContext,
        edited: { character: string; ports: CharacterPorts },
        change: ListChange,
    ): Promise<{ done: ListChange; show: number | null } | { rejected: string; drop: boolean }> => {
        const read = await edited.ports.readGreetings(context.user, edited.character);
        if (read === null) return { rejected: GONE, drop: false };
        const { list, defaultId } = read;
        const hashOf = (id: number) => list.find((each) => each.id === id)?.hash;
        const refused = (result: GreetingChanged) => ({
            rejected: result.ok ? GREETING_GONE : result.reason,
            drop: false,
        });
        if (change.kind === 'deleted') {
            const position = Math.min(change.position, list.length);
            const added = await edited.ports.changeGreetings(context, edited.character, {
                op: 'add',
                text: change.text,
                position,
                expectedLength: list.length,
            });
            if (!added.ok) return { rejected: added.same === undefined ? added.reason : WOULD_DUPLICATE, drop: false };
            if (added.id === undefined) return refused(added);
            if (change.wasDefault) {
                const hash = (await edited.ports.readGreetings(context.user, edited.character))?.list.find(
                    (g) => g.id === added.id,
                )?.hash;
                if (hash !== undefined)
                    await edited.ports.changeGreetings(context, edited.character, {
                        op: 'default',
                        id: added.id,
                        hash,
                    });
            }
            return { done: { kind: 'added', id: added.id }, show: added.id };
        }
        const place = placeOf(list, change.id);
        const hash = hashOf(change.id);
        if (place.at < 0 || hash === undefined) return { rejected: GREETING_GONE, drop: true };
        if (change.kind === 'added') {
            const deleted = await edited.ports.changeGreetings(context, edited.character, {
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
        // Move back before its former next neighbor, else after its former previous one.
        const beside = [
            { side: 'before', target: change.next },
            { side: 'after', target: change.prev },
        ] as const;
        const back = beside.find(
            ({ target }) => target !== null && target !== change.id && hashOf(target) !== undefined,
        );
        if (!back) return { rejected: CHANGED_SINCE, drop: false };
        const target = back.target!;
        const moved = await edited.ports.changeGreetings(context, edited.character, {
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

    // Reverses the newest greeting list step in `from` and pushes its inverse onto the other stack. Undoing a delete
    // re-adds the greeting under a new id; the remaining list steps are rewritten to that id.
    const reverseListStep = async (context: ActionContext, from: 'undo' | 'redo'): Promise<ActionResult> => {
        const open = opened(context.session);
        if (!open) return { rejected: NOTHING_OPEN, changed: [] };
        const steps = open.now[from];
        const at = steps.findLastIndex((each) => each.field === GREETINGS_PART);
        if (at < 0) return { rejected: from === 'undo' ? NOTHING_TO_UNDO : NOTHING_TO_REDO, changed: [] };
        const taken = steps[at] as ListStep;
        // Ports don't touch steps, so `at` is still valid after they write.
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
            return {
                ...left,
                [from]: left[from].map(renamed),
                [other]: documents.kept([...left[other].map(renamed), back]),
            };
        });
        const outcome: StepOutcome = show === null ? undefined : { show };
        return {
            changed: [EDITS_VIEW, ...ownState(open, [GREETINGS_VIEW])],
            own: [GREETINGS_VIEW, EDITS_VIEW],
            outcome,
        };
    };

    // Deletes, moves, or sets the default greeting; a delete or move is a step of the greeting list.
    const changeList = async (
        context: ActionContext,
        open: { character: string; ports: CharacterPorts },
        op: GreetingOp,
    ): Promise<GreetingChanged> => {
        const read =
            op.op === 'delete' || op.op === 'move'
                ? await open.ports.readGreetings(context.user, open.character)
                : null;
        const done = await open.ports.changeGreetings(context, open.character, op);
        const place = read && placeOf(read.list, op.id);
        if (!done.ok || !read || !place || place.at < 0) return done;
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
        return done;
    };

    // Takes back the editing `payload.edit` of a field or greeting (`characterEditor.cancel`).
    const cancel = (context: ActionContext, field: Part, payload: DocumentCancel) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const views = [CARD_VIEW, GREETINGS_VIEW];
            const answered = (outcome: EditCanceled): ActionResult => ({
                changed: [EDITS_VIEW, ...ownState(open, views)],
                own: [...views, EDITS_VIEW],
                outcome,
            });
            const edit = open.now.edits?.[field];
            const id = greetingOfKey(field);
            if (id !== null && edit?.id === payload.edit && edit.from === null) {
                const read = await open.ports.readGreetings(context.user, open.character);
                const greeting = read?.list.find((each) => each.id === id);
                // Deleted elsewhere already.
                if (!greeting) return answered({ overwrote: false, removed: true });
                const deleted = await changeList(context, open, { op: 'delete', id, hash: greeting.hash });
                if (!deleted.ok) return { rejected: deleted.reason, changed: [], own: [GREETINGS_VIEW] };
                documents.finish(context.session, field, payload.edit);
                return answered({ overwrote: greeting.text !== edit.at, removed: true });
            }
            const done = await documents.cancel(context.session, partsOf(context, open), field, payload);
            if ('outcome' in done) return answered({ ...done.outcome, removed: false });
            if ('refused' in done)
                return { rejected: 'blank' in done.refused ? WOULD_BLANK : WOULD_DUPLICATE, changed: [] };
            return done.rejected === 'missing'
                ? { rejected: GONE, changed: [CARD_VIEW] }
                : { rejected: GREETING_GONE, changed: [GREETINGS_VIEW] };
        });

    // Applies the inverse of the newest `field` step in `from` over the part's current value, and pushes the
    // re-inverse onto the other stack.
    const reverse = (context: ActionContext, field: Part, from: 'undo' | 'redo', edit?: string) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            if (field === GREETINGS_PART) return reverseListStep(context, from);
            const open = opened(context.session);
            if (!open) return { rejected: NOTHING_OPEN, changed: [] };
            const done = await documents.reverse(context.session, partsOf(context, open), field, from, edit);
            if ('rejected' in done) {
                const { rejected, dropped } = done;
                if (rejected === 'nothing')
                    return { rejected: from === 'undo' ? NOTHING_TO_UNDO : NOTHING_TO_REDO, changed: [] };
                const changed = rejected === 'missing' ? [CARD_VIEW] : dropped ? [EDITS_VIEW] : [];
                return { rejected: REVERSE_REFUSED[rejected], changed };
            }
            const views = [CARD_VIEW, GREETINGS_VIEW];
            return { changed: [EDITS_VIEW, ...ownState(open, views)], own: [...views, EDITS_VIEW] };
        });

    // Sets the given (non-undefined) parts of the tab's new character.
    const setParts = (context: ActionContext, parts: v.InferOutput<(typeof actions)['characterEditor.newParts']>) =>
        inLane(context.session, async (): Promise<ActionResult> => {
            if (newOf(context.session) === null) return { rejected: NOT_NEW, changed: [] };
            const given = Object.fromEntries(Object.entries(parts).filter(([, value]) => value !== undefined));
            updateNew(context.session, (now) => ({ ...now, ...given }));
            return { changed: [CARD_VIEW] };
        });

    const readTab = async (context: ViewContext): Promise<TabView> => ({ tab: await ports.shownTab(context) });

    const readNames = async (context: ViewContext): Promise<NamesView> => {
        const at = editing(context.session);
        return { names: at === null ? null : await ports.names(context, at.character) };
    };

    const allViews = [CARD_VIEW, EDITS_VIEW, GREETINGS_VIEW, IMAGE_VIEW, TAB_VIEW, NAMES_VIEW];
    // Resets the tab to `subject`, clearing undo/redo and `includes`; deletes a previous new character's image.
    const start = async (context: ActionContext, subject: EditorState['subject']) => {
        const had = newOf(context.session) !== null;
        state.set(context.session, { subject, undo: [], redo: [], includes: {} });
        if (had) await ports.writeImage(context.user, context.session, null);
    };
    const setImage = async (context: ActionContext, image: string | null): Promise<ActionResult> => {
        if (newOf(context.session) === null) return { rejected: NOT_NEW, changed: [] };
        await ports.writeImage(context.user, context.session, image);
        updateNew(context.session, (now) => ({ ...now, crop: null }));
        return { changed: [IMAGE_VIEW, CARD_VIEW] };
    };

    const feature = defineFeature({
        schemas: actions,
        saves: {
            'characterEditor.open': 'steps',
            'characterEditor.new': 'steps',
            'characterEditor.newImage': 'steps',
            'characterEditor.removeNewImage': 'steps',
            'characterEditor.create': 'files',
            'characterEditor.write': 'steps',
            'characterEditor.set': 'steps',
            'characterEditor.undo': 'steps',
            'characterEditor.redo': 'steps',
            'characterEditor.cancel': 'steps',
            'characterEditor.finish': 'steps',
            'characterEditor.typeName': 'steps',
            'characterEditor.greetingWrite': 'steps',
            'characterEditor.greetingAdd': 'steps',
            'characterEditor.greeting': 'steps',
        },
        views: {
            [CARD_VIEW]: readCard,
            [EDITS_VIEW]: readEdits,
            [GREETINGS_VIEW]: readGreetings,
            [IMAGE_VIEW]: readImage,
            [TAB_VIEW]: readTab,
            [NAMES_VIEW]: readNames,
        },
        querySchemas: queries,
        queries: {
            'characterEditor.counts': async ({ user, tab }, { character }) => {
                const counts = await ports.counts(user, tab, character);
                if (counts === null) throw new Refused(GONE);
                return counts;
            },
        },
        state,
        subject: async (user, session) => {
            const subject = (await state.stored(user, session))?.subject;
            if (subject === undefined) return null;
            // No key: a new character belongs to its tab, so no `tabs.openPage` should find it by subject.
            if ('new' in subject) return { name: subject.new.name };
            const character = subject.character;
            const record = await ports.readCard(user, character);
            return record === null ? 'gone' : { name: record.name, key: keyOf(character) };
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
            'characterEditor.newImage': (context) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    if (!context.upload) return { rejected: 'Choose an image.', changed: [] };
                    const image = await ports.imageOf(context.upload);
                    return typeof image === 'string'
                        ? setImage(context, image)
                        : { rejected: image.refused, changed: [] };
                }),
            'characterEditor.removeNewImage': (context) => inLane(context.session, () => setImage(context, null)),
            'characterEditor.create': (context) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const made = newOf(context.session);
                    if (made === null) return { rejected: NOT_NEW, changed: [] };
                    const name = made.name.trim();
                    if (name === '') return { rejected: NAME_NEEDED, changed: [] };
                    const image = await ports.readImage(context.user, context.session);
                    const outcome = await ports.create(context, { ...made, name }, image);
                    if ('refused' in outcome) return { rejected: outcome.refused, changed: [] };
                    await start(context, { character: outcome.character });
                    return { changed: allViews, opensViews: allViews, outcome };
                }),
            'characterEditor.write': (context, { field, ...payload }) => write(context, field, payload),
            'characterEditor.set': set,
            'characterEditor.undo': (context, { field, edit }) => reverse(context, field as Part, 'undo', edit),
            'characterEditor.redo': (context, { field, edit }) => reverse(context, field as Part, 'redo', edit),
            'characterEditor.cancel': (context, { field, ...payload }) => cancel(context, field as Part, payload),
            'characterEditor.finish': (context, { field, edit }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    documents.finish(context.session, field, edit);
                    return { changed: [] };
                }),
            'characterEditor.typeName': (context, { name }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    update(context.session, (now) => ({ ...now, typedName: name }));
                    return { changed: [EDITS_VIEW] };
                }),
            'characterEditor.greetingWrite': (context, { id, ...payload }) => write(context, greetingKey(id), payload),
            'characterEditor.greetingAdd': (context, { text, change, edit }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const open = opened(context.session);
                    if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                    if (text === '') return { changed: [], outcome: { blank: true } satisfies GreetingOutcome };
                    const added = await open.ports.changeGreetings(context, open.character, { op: 'add', text });
                    if (!added.ok) {
                        if (added.same === undefined) return { rejected: added.reason, changed: [] };
                        return { changed: [], outcome: { same: added.same } satisfies GreetingOutcome };
                    }
                    if (added.id === undefined) return { rejected: GREETING_GONE, changed: [] };
                    const id = added.id;
                    update(context.session, (now) => {
                        const key = greetingKey(id);
                        const includes = { ...now.includes, [key]: change };
                        const edits =
                            edit === undefined
                                ? now.edits
                                : { ...now.edits, [key]: { id: edit, from: null, at: text, overwrote: false } };
                        return listStepped({ ...now, includes, edits }, { kind: 'added', id });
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
                    const done = await changeList(context, open, op);
                    if (!done.ok) return { rejected: done.reason, changed: [], own: [GREETINGS_VIEW] };
                    return {
                        changed: [EDITS_VIEW, ...ownState(open, [GREETINGS_VIEW])],
                        own: [GREETINGS_VIEW, EDITS_VIEW],
                    };
                }),
            // In the tab's lane, so the tab chosen last is stored last.
            'characterEditor.showTab': (context, { tab }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    await ports.showTab(context, tab);
                    return { changed: [TAB_VIEW] };
                }),
            // In the tab's lane so `ports.showGreeting` sees the tab's latest move before storing this one.
            'characterEditor.showGreeting': (context, { id, hash, order }) =>
                inLane(context.session, async (): Promise<ActionResult> => {
                    const open = opened(context.session);
                    if (!open) return { rejected: NOTHING_OPEN, changed: [] };
                    if (!(await open.ports.showGreeting(context, open.character, id, hash, order)))
                        return { rejected: GREETING_GONE, changed: [GREETINGS_VIEW] };
                    return { changed: [GREETINGS_VIEW] };
                }),
        },
    });
    return { feature, subjectKey: keyOf };
}
