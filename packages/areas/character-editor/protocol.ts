import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

export const PAGE: PageSpec = { id: 'character', actsOnChat: false, area: 'right' };

// The card the tab edits (`CardView`), and what of it the tab wrote and can undo (`EditsView`).
export const CARD_VIEW = 'characterEditor.card';
export const EDITS_VIEW = 'characterEditor.edits';
// The character's greetings, and the one its pager shows (`GreetingsView`).
export const GREETINGS_VIEW = 'characterEditor.greetings';
// A new character's image (`ImageView`).
export const IMAGE_VIEW = 'characterEditor.image';

// Text written as typed, with the write protocol (`characterEditor.write`). `depth_prompt`: the character's note.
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
// Values a control sets whole (`characterEditor.set`): the character's note's depth and role, and talkativeness.
export const VALUE_FIELDS = ['depth_prompt_depth', 'depth_prompt_role', 'talkativeness'] as const;
export const FIELDS = [...TEXT_FIELDS, ...VALUE_FIELDS] as const;

export type TextField = (typeof TEXT_FIELDS)[number];
export type ValueField = (typeof VALUE_FIELDS)[number];
export type Field = (typeof FIELDS)[number];

// A greeting's text, as undo and redo and `EditsView` name it.
export type GreetingKey = `greeting:${number}`;
export const greetingKey = (id: number): GreetingKey => `greeting:${id}`;
export const greetingOfKey = (key: string): number | null => {
    const found = /^greeting:(\d+)$/.exec(key);
    return found ? Number(found[1]) : null;
};
// The list of greetings, as undo and redo name its adds, deletes and moves: a history apart from each greeting's text.
export const GREETINGS_PART = 'greetings';
// What a step of undo and redo changed, and what `EditsView.includes` is kept for: a field, a greeting's text, or the
// list of greetings (which `includes` never names).
export type Part = Field | GreetingKey | typeof GREETINGS_PART;

// A value as the card holds it: null for one it lacks.
export type CardValue = string | number | boolean | null;

// The tab's subject: a character, by its avatar, which a rename keeps.
export type Subject = { character: string };
// The avatar a new character's card is shown under: it has none until it is made.
export const NEW_CHARACTER = '';
// The key the tabs find the tab editing the character by (`tabs.openPage`'s `subject`).
export const subjectKey = (avatar: string) => `character:${avatar}`;

// The part of the avatar image a card shows (`CropRect` of public/scripts/popup.js), in the image's pixels.
export type Crop = { x: number; y: number; width: number; height: number };

// What a new character has that a made one keeps outside its card: the books it links besides its world, its tags'
// ids, and the crop of its image.
export type NewParts = { extraBooks: string[]; tags: string[]; crop: Crop | null };

// `avatar`, `name`: the character's (`NEW_CHARACTER` for a new one). `text`: each text field's ('' for one the card
// lacks); `values`: each value field's. `fav`: whether it is a favorite. `world`: the name of the world its card links,
// null for none; `book`: whether the card has a book of its own (embedded lore). `new`: a new character's own parts;
// null for a made one.
export type Card = {
    avatar: string;
    name: string;
    fav: boolean;
    world: string | null;
    book: boolean;
    text: Record<TextField, string>;
    values: Record<ValueField, CardValue>;
    new: NewParts | null;
};

// `card`: null while the tab edits nothing.
export type CardView = { card: Card | null };

// `includes`: by part, the latest of the page's edits (a write's `change`) the stored text holds. `undo`, `redo`: the
// parts of the steps the tab can undo or redo, the next one's first, each once; empty when there is none.
export type EditsView = { includes: Partial<Record<Part, string>>; undo: Part[]; redo: Part[] };

// A greeting by its id (docs/design/greeting-ids.md), with its text's hash, which its operations name it by.
export type Greeting = { id: number; text: string; hash: number };
// `list`: the character's greetings in the card's order; `defaultId`: the default's id, null for none. `shown`: the id
// of the greeting the tab's pager shows, the tab's view setting `char_info/greeting`; null for the first.
export type GreetingsView = {
    greetings: { avatar: string; list: Greeting[]; defaultId: number | null } | null;
    shown: number | null;
};

// A new character's image, a data URL; null for none, and for a made character.
export type ImageView = { image: string | null };

// A write's outcome: the field's text as stored, which holds the write; or, refused, the text it holds now, over which
// the page rebases what it wrote and writes again.
export type WriteOutcome = { stored: string } | { stale: string };
// A set's outcome: the value stored; or, refused, the value now, which the control shows instead.
export type SetOutcome = { stored: CardValue } | { stale: CardValue };
// A greeting write's outcome, as `WriteOutcome` (`id`: the greeting's), or held: refused for being blank, or for
// being the text of the greeting `same`; the page keeps such a text unwritten.
export type GreetingOutcome = { stored: string; id: number } | { stale: string } | { same: number } | { blank: true };
// An undo or redo of the list of greetings: the greeting the pager is to show, the one the step added or moved, or the
// one now in the place of the one it deleted; none when the list is empty.
export type StepOutcome = { show: number } | undefined;

const id = v.pipe(v.string(), v.minLength(1));
const cardValue = v.union([v.string(), v.number(), v.boolean(), v.null()]);
const greetingId = v.pipe(v.number(), v.integer(), v.minValue(0));
const hash = v.pipe(v.number(), v.finite());
export const crop = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() });
const part = v.union([v.picklist(FIELDS), v.pipe(v.string(), v.regex(/^greeting:\d+$/)), v.literal(GREETINGS_PART)]);

// One replacement, in the positions of the text it applies to, with the text it removes (`src/draft-merge.js`).
const draftChange = v.object({
    from: v.pipe(v.number(), v.integer(), v.minValue(0)),
    to: v.pipe(v.number(), v.integer(), v.minValue(0)),
    insert: v.string(),
    deleted: v.string(),
});
export type DraftChange = v.InferOutput<typeof draftChange>;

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
    // The tab edits the character; a tab that edited it already keeps its undo and redo.
    'characterEditor.open': v.object({ character: id }),
    // The tab edits a new character, the tab's own: kept with it (through a reload) until the character is made, the
    // tab opens another, or it closes. Its fields are written, undone and redone as a made character's are.
    'characterEditor.new': v.object({}),
    // Sets the parts given of the tab's new character (a made one's are set through the rest of the app).
    'characterEditor.newParts': v.object({
        name: v.optional(v.string()),
        fav: v.optional(v.boolean()),
        world: v.optional(v.nullable(v.string())),
        extraBooks: v.optional(v.array(v.string())),
        tags: v.optional(v.array(v.string())),
        crop: v.optional(v.nullable(crop)),
    }),
    // The tab's new character's image, a data URL (null: none); a crop of the image before it is forgotten.
    'characterEditor.newImage': v.object({ image: v.nullable(v.pipe(v.string(), v.startsWith('data:image/'))) }),
    // The field is to be `text`, written over the text `changes` undone on it give (its base): stored if the field is
    // that base still, laid over the field's text if the two changed different text, else refused (`WriteOutcome`).
    // `change`: the page's id for the newest of its edits the write holds, named by `EditsView.includes` once stored.
    'characterEditor.write': v.object({
        field: v.picklist(TEXT_FIELDS),
        text: v.string(),
        changes: v.array(draftChange),
        change: id,
    }),
    // The field is to be `value`, set by a control showing `base`: stored if the field is `base` still, else refused
    // (`SetOutcome`).
    'characterEditor.set': v.object({ field: v.picklist(VALUE_FIELDS), value: cardValue, base: cardValue }),
    // Undoes the tab's newest step of the part `field`: its reverse laid over the part as it is, refused when the part's
    // text was changed since where the step changed it. Of the list of greetings (`StepOutcome`): an add is undone by a
    // delete, a delete by adding its text back in its place (under a new id), a move by a move back beside a neighbor.
    'characterEditor.undo': v.object({ field: part }),
    // Redoes the tab's newest undone step of `field`, as `characterEditor.undo` undoes.
    'characterEditor.redo': v.object({ field: part }),
    // The greeting's text is to be `text`, as `characterEditor.write` writes a field (`GreetingOutcome`).
    'characterEditor.greetingWrite': v.object({
        id: greetingId,
        text: v.string(),
        changes: v.array(draftChange),
        change: id,
    }),
    // Adds a greeting of `text` after the others, `change` its first edit (`GreetingOutcome`).
    'characterEditor.greetingAdd': v.object({ text: v.string(), change: id }),
    // Deletes, moves or makes default a greeting, named by its id and its text's hash (docs/design/greeting-ids.md).
    // A delete or a move is a step of the tab's undo of the list of greetings, as `characterEditor.greetingAdd` is.
    'characterEditor.greeting': greetingOp,
    // The tab's pager shows the greeting (the tab's view setting `char_info/greeting`), unless a later move of the
    // tab's is kept already: `order`, increasing, places the move among the tab's.
    'characterEditor.showGreeting': v.object({ id: greetingId, hash, order: v.pipe(v.number(), v.safeInteger()) }),
} satisfies ActionSchemas;
