import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

export const PAGE: PageSpec = { id: 'character', actsOnChat: false, area: 'right' };

// The card the tab edits (`CardView`), and what of it the tab wrote and can undo (`EditsView`).
export const CARD_VIEW = 'characterEditor.card';
export const EDITS_VIEW = 'characterEditor.edits';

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

// A value as the card holds it: null for one it lacks.
export type CardValue = string | number | boolean | null;

// The tab's subject: a character, by its avatar, which a rename keeps.
export type Subject = { character: string };
// The key the tabs find the tab editing the character by (`tabs.openPage`'s `subject`).
export const subjectKey = (avatar: string) => `character:${avatar}`;

// `avatar`, `name`: the character's. `text`: each text field's ('' for one the card lacks); `values`: each value
// field's.
export type Card = {
    avatar: string;
    name: string;
    text: Record<TextField, string>;
    values: Record<ValueField, CardValue>;
};

// `card`: null while the tab edits nothing.
export type CardView = { card: Card | null };

// `includes`: by field, the latest of the page's edits (a write's `change`) the stored text holds. `undo`, `redo`: the
// fields of the steps the tab can undo or redo, the next one's first, each once; empty when there is none.
export type EditsView = { includes: Partial<Record<Field, string>>; undo: Field[]; redo: Field[] };

// A write's outcome: the field's text as stored, which holds the write; or, refused, the text it holds now, over which
// the page rebases what it wrote and writes again.
export type WriteOutcome = { stored: string } | { stale: string };
// A set's outcome: the value stored; or, refused, the value now, which the control shows instead.
export type SetOutcome = { stored: CardValue } | { stale: CardValue };

const id = v.pipe(v.string(), v.minLength(1));
const cardValue = v.union([v.string(), v.number(), v.boolean(), v.null()]);

// One replacement, in the positions of the text it applies to, with the text it removes (`src/draft-merge.js`).
const draftChange = v.object({
    from: v.pipe(v.number(), v.integer(), v.minValue(0)),
    to: v.pipe(v.number(), v.integer(), v.minValue(0)),
    insert: v.string(),
    deleted: v.string(),
});
export type DraftChange = v.InferOutput<typeof draftChange>;

export const actions = {
    // The tab edits the character; a tab that edited it already keeps its undo and redo.
    'characterEditor.open': v.object({ character: id }),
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
    // Undoes the tab's newest step, or with `field` its newest step of that field: its reverse laid over the field as
    // it is, refused when the field's text was changed since where the step changed it.
    'characterEditor.undo': v.object({ field: v.optional(v.picklist(FIELDS)) }),
    // Redoes the tab's newest undone step, or its newest of `field`, as `characterEditor.undo` undoes.
    'characterEditor.redo': v.object({ field: v.optional(v.picklist(FIELDS)) }),
} satisfies ActionSchemas;
