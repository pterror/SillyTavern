import * as v from 'valibot';
import type { ActionSchemas, Avatar, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';
import { documentCancel, documentWrite } from '@st/protocol/documents';
import type { CancelOutcome } from '@st/protocol/documents';
import { voice } from '@st/protocol/voice';
import type { NameValues, Voice } from '@st/protocol/voice';

export const PAGE: PageSpec = { id: 'character', actsOnChat: false };

// `CardView`: the card the tab edits. `EditsView`: the tab's writes and undo/redo state.
export const CARD_VIEW = 'characterEditor.card';
export const EDITS_VIEW = 'characterEditor.edits';
// `GreetingsView`.
export const GREETINGS_VIEW = 'characterEditor.greetings';
// `ImageView`.
export const IMAGE_VIEW = 'characterEditor.image';
// `TabView`.
export const TAB_VIEW = 'characterEditor.tab';
// `NamesView`.
export const NAMES_VIEW = 'characterEditor.names';

// Text fields, written as typed via the write protocol (`characterEditor.write`). `depth_prompt`: the character's
// note.
export const TEXT_FIELDS = [
    'description',
    'personality',
    'scenario',
    'mes_example',
    'creator_notes',
    'system_prompt',
    'post_history_instructions',
    'creator',
    'character_version',
    'depth_prompt',
] as const;
// Fields a control sets whole (`characterEditor.set`): the character's note depth and role, and talkativeness.
export const VALUE_FIELDS = ['depth_prompt_depth', 'depth_prompt_role', 'talkativeness'] as const;
export const FIELDS = [...TEXT_FIELDS, ...VALUE_FIELDS] as const;

export type TextField = (typeof TEXT_FIELDS)[number];
export type ValueField = (typeof VALUE_FIELDS)[number];
export type Field = (typeof FIELDS)[number];

// Key for a greeting's text in undo/redo and `EditsView`.
export type GreetingKey = `greeting:${number}`;
export const greetingKey = (id: number): GreetingKey => `greeting:${id}`;
export const greetingOfKey = (key: string): number | null => {
    const found = /^greeting:(\d+)$/.exec(key);
    return found ? Number(found[1]) : null;
};
// Part name for greeting list adds, deletes and moves in undo/redo; a history separate from each greeting's text.
export const GREETINGS_PART = 'greetings';
// What an undo/redo step changes and `EditsView.includes` is keyed by: a field, a greeting's text, or the greeting list
// (never a key of `includes`).
export type Part = Field | GreetingKey | typeof GREETINGS_PART;

// Null if the card lacks the value.
export type CardValue = string | number | boolean | null;

// `character`: id.
export type Subject = { character: string };
// Stands for the id of a new character, which has none until created.
export const NEW_CHARACTER = '';
// Subject key for `tabs.openPage`'s `subject`.
const SUBJECT = 'character:';
export const subjectKey = (character: string) => `${SUBJECT}${character}`;
// The character such a key is of; null for a character not created yet.
export const characterOfSubject = (key: string): string | null =>
    key.startsWith(SUBJECT) && key.length > SUBJECT.length ? key.slice(SUBJECT.length) : null;

// What is shown of the image, in its pixels.
export type Crop = { x: number; y: number; width: number; height: number };

// Parts of a new character that a created one keeps outside its card: its main lorebook (`world`) and the others it
// links to, by name, tag ids, the switched uses of those tags (`{ [tag id]: public }`, only where that isn't the tag's
// default), and the image crop.
export type NewParts = {
    world: string | null;
    extraBooks: string[];
    tags: string[];
    tagUses: Record<string, boolean>;
    crop: Crop | null;
};

export type Lorebook = { id: string; name: Data };

// `character`: `NEW_CHARACTER` for a new character. `picture`: null without one, as for a new character, whose is in
// `ImageView`. `text`: '' for a field the card lacks. `lorebook`: the main one it links to; `extraBooks`: the others.
// `hasSource`: it is known what page it was downloaded from. `new`: null for a created character.
export type Card = {
    character: string;
    picture: Avatar | null;
    name: Data;
    fav: boolean;
    lorebook: Lorebook | null;
    extraBooks: Lorebook[];
    hasSource: boolean;
    text: Record<TextField, string>;
    values: Record<ValueField, CardValue>;
    new: (Omit<NewParts, 'world' | 'extraBooks'> & { world: Data | null; extraBooks: Data[] }) | null;
};

// How a card's text reads: `greeting` as a message, `notes` with HTML (creator's notes, description), `literal` with
// HTML tags escaped (markdown links and images still render).
export type CardTextKind = 'notes' | 'literal' | 'greeting';
// The voice of `card`'s text of `kind`, whose names are that character's: `names`, from `NamesView`.
export const cardVoice = (card: string, kind: CardTextKind, names: NameValues | null): Voice =>
    voice({
        reads: kind === 'greeting' ? 'message' : kind,
        names,
        scope: { character: card, speaker: null, persona: null, user: null },
    });

// `card`: null if the tab edits nothing.
export type CardView = { card: Card | null };

// What the names in the texts of the tab's card stand for; null if the tab edits nothing.
export type NamesView = { names: NameValues | null };

// `includes`: per part, the newest page edit id (a write's `change`) the stored text contains. `undo`, `redo`:
// distinct parts with steps to undo or redo, next first. `typedName`: the name as typed so far while it is being edited, else
// null.
export type EditsView = {
    includes: Partial<Record<Part, string>>;
    undo: Part[];
    redo: Part[];
    typedName: string | null;
};

// `id`: a whole number, unique within the card and never reused for another of its greetings. `hash`: of the text;
// operations name a greeting by id and hash.
export type Greeting = { id: number; text: string; hash: number };
// `list`: in card order. `defaultId`: null for none. `shown`: id of the greeting the tab's pager shows (view setting
// `char_info/greeting`); null for the first.
export type GreetingsView = {
    greetings: { character: string; list: Greeting[]; defaultId: number | null } | null;
    shown: number | null;
};

// A new character's image as a data URL; null if none, or for a created character.
export type ImageView = { image: string | null };

// The field tab shown (view setting `char_info/tab`); null if none was chosen.
export type TabView = { tab: string | null };

// The fields whose tokens are counted.
export const COUNTED_FIELDS = [
    'name',
    'description',
    'personality',
    'scenario',
    'mes_example',
    'system_prompt',
    'post_history_instructions',
    'depth_prompt',
    'creator_notes',
] as const;
export type CountedField = (typeof COUNTED_FIELDS)[number];
// The tokens of a stored character's texts for the connection the tab uses. `greetings`: in card order. `counts`: null
// without a connection to count with. `contextSize`: in tokens.
export type Counts = {
    counts: { fields: Record<CountedField, number>; greetings: number[] } | null;
    contextSize: number;
};

// What a new character asked for that was gone when it was created. `lorebooks`: names.
export type Created = { character: string; missing: { tags: number; lorebooks: Data[] } };

// `stored`: the stored text, including the write. `stale`: the write was refused; the current text, onto which the
// page rebases and retries.
export type WriteOutcome = { stored: string } | { stale: string };
// `stored`: the stored value. `stale`: refused; the current value, which the control shows instead.
export type SetOutcome = { stored: CardValue } | { stale: CardValue };
// As `WriteOutcome` (`id`: the greeting's), plus refusals for blank text or a duplicate of greeting `same`; the page
// keeps refused text as an unsaved draft.
export type GreetingOutcome = { stored: string; id: number } | { stale: string } | { same: number } | { blank: true };
// `removed`: the editing had added the greeting, so it was deleted.
export type EditCanceled = CancelOutcome & { removed: boolean };
// Undo/redo of a greeting list step. `show`: the greeting the pager should show: the one added or moved, or the one now
// at a deleted greeting's place. Undefined if the list is empty.
export type StepOutcome = { show: number } | undefined;

const id = v.pipe(v.string(), v.minLength(1));
const cardValue = v.union([v.string(), v.number(), v.boolean(), v.null()]);
const greetingId = v.pipe(v.number(), v.integer(), v.minValue(0));
const hash = v.pipe(v.number(), v.finite());
export const crop = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() });
const textPart = v.union([v.picklist(TEXT_FIELDS), v.pipe(v.string(), v.regex(/^greeting:\d+$/))]);
const part = v.union([v.picklist(FIELDS), v.pipe(v.string(), v.regex(/^greeting:\d+$/)), v.literal(GREETINGS_PART)]);

export type { DraftChange } from '@st/protocol/documents';

const greetingOp = v.variant('op', [
    v.object({ op: v.literal('delete'), id: greetingId, hash }),
    v.object({
        op: v.literal('move'),
        id: greetingId,
        hash,
        side: v.picklist(['before', 'after']),
        target: greetingId,
        targetHash: hash,
    }),
    v.object({ op: v.literal('default'), id: greetingId, hash }),
    v.object({ op: v.literal('undefault'), id: greetingId, hash }),
]);
export type GreetingOp = v.InferOutput<typeof greetingOp>;

export const actions = {
    // Opens the character in the tab; reopening the same character keeps undo/redo.
    'characterEditor.open': v.object({ character: id }),
    // Starts a new character owned by the tab. It persists across reloads until it is created, the tab opens
    // another, or the tab closes. Its fields support write/undo/redo as a stored character's do.
    'characterEditor.new': v.object({}),
    // Sets the given parts of the tab's new character (a created character's are set elsewhere in the app).
    'characterEditor.newParts': v.object({
        name: v.optional(v.string()),
        fav: v.optional(v.boolean()),
        world: v.optional(v.nullable(v.string())),
        extraBooks: v.optional(v.array(v.string())),
        tags: v.optional(v.array(v.string())),
        tagUses: v.optional(v.record(v.string(), v.boolean())),
        crop: v.optional(v.nullable(crop)),
    }),
    // The upload is the new character's image; resets its crop.
    'characterEditor.newImage': v.object({}),
    'characterEditor.removeNewImage': v.object({}),
    // Creates the tab's new character, which the tab then edits (`Created`).
    'characterEditor.create': v.object({}),
    // Writes the field as a shared document (`documentWrite`, `WriteOutcome`).
    'characterEditor.write': v.object({ field: v.picklist(TEXT_FIELDS), ...documentWrite }),
    // Sets `value` from a control that showed `base`; refused unless the field is still `base` (`SetOutcome`).
    'characterEditor.set': v.object({ field: v.picklist(VALUE_FIELDS), value: cardValue, base: cardValue }),
    // Undoes the tab's newest step on `field`, applying its inverse over the current value; refused if the part was
    // since changed where the step changed it. For the greeting list (`StepOutcome`): an add undoes by deleting, a
    // delete by re-adding the text at its position (under a new id), a move by moving back beside a former neighbor.
    // `edit`: the editing of the field going on (`documentWrite`), which canceling takes back with this in it.
    'characterEditor.undo': v.object({ field: part, edit: v.optional(id) }),
    // Redoes the newest undone step on `field`; same rules as `characterEditor.undo`.
    'characterEditor.redo': v.object({ field: part, edit: v.optional(id) }),
    // Takes back an editing of a field or greeting, as one undoable step (`EditCanceled`). A greeting it added is deleted, a
    // step of the greeting list.
    'characterEditor.cancel': v.object({ field: textPart, ...documentCancel }),
    // Ends an editing, which can't be canceled any more.
    'characterEditor.finish': v.object({ field: textPart, edit: id }),
    // Keeps the name as typed while it is being edited (null: it no longer is), so that a reload doesn't lose it.
    'characterEditor.typeName': v.object({ name: v.nullable(v.string()) }),
    // Writes a greeting's text like `characterEditor.write` (`GreetingOutcome`).
    'characterEditor.greetingWrite': v.object({ id: greetingId, ...documentWrite }),
    // Appends a greeting; `change`: id of its first edit (`GreetingOutcome`); `edit`: the editing that adds it.
    'characterEditor.greetingAdd': v.object({ text: v.string(), change: id, edit: v.optional(id) }),
    // Deletes, moves, or sets/unsets the default greeting, named by id and text hash.
    // Deletes and moves are undoable greeting list steps, as `characterEditor.greetingAdd` is.
    'characterEditor.greeting': greetingOp,
    // Sets the greeting the tab's pager shows (view setting `char_info/greeting`). `order` increases per move; ignored
    // if a later move is already stored.
    'characterEditor.showGreeting': v.object({ id: greetingId, hash, order: v.pipe(v.number(), v.safeInteger()) }),
    // Sets the tab's field tab.
    'characterEditor.showTab': v.object({ tab: v.string() }),
} satisfies ActionSchemas;

export const queries = {
    // `Counts`.
    'characterEditor.counts': v.object({ character: v.pipe(v.string(), v.regex(/^[1-9]\d*$/)) }),
} satisfies ActionSchemas;
