import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import { documentCancel, documentWrite } from '@st/protocol/documents';
import { voice } from '@st/protocol/voice';
import type { NameValues, Voice } from '@st/protocol/voice';
import type { Data } from '@st/protocol/text';

export const LIST_VIEW = 'swipes.list';
export const COUNTS_VIEW = 'swipes.counts';
export const MATCHES_VIEW = 'swipes.matches';
export const VIEWS = [LIST_VIEW, COUNTS_VIEW, MATCHES_VIEW] as const;
// `EditsView`: the tab's greeting text writes and their undo and redo, per greeting (`greetingPart`).
export const EDITS_VIEW = 'swipes.edits';

const characterId = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));

// The swipes of a message, the greetings at the start of the tab's chat, or those of a character.
const target = v.union([
    v.object({ message: v.pipe(v.string(), v.minLength(1)) }),
    v.object({ firstMessage: v.literal(true) }),
    v.object({ greetings: characterId }),
]);

export type Target = v.InferOutput<typeof target>;

export type Item = {
    id: string;
    index: number;
    text: string;
    name: Data;
    role: 'user' | 'assistant' | 'system';
    date: number | null;
    nodeId: string | null;
    /** Card greeting this row is (for a stored opening, the greeting it links to), on its character's card. */
    card: CardGreetingRef | null;
    /**
     * The open chat's opening for this greeting: its node id, or null for a card greeting no stored opening holds.
     * null when the chat doesn't offer this greeting.
     */
    inChat: { nodeId: string | null } | null;
    /** What the names in the text stand for; null where it has none. */
    macros: NameValues | null;
    /** Authorship for macro expansion; null when all macros expand from the list's scope. */
    authorship: Authorship | null;
};

/** A copy: a view's objects change in place, and a voice must not, or nothing would see its names change. */
const namesIn = (macros: NameValues | null): NameValues | null =>
    macros === null ? null : (JSON.parse(JSON.stringify(macros)) as NameValues);

/** A swipe, or a greeting of a list. */
export const swipeVoice = ({ macros, authorship }: Item): Voice =>
    voice({ reads: 'message', names: namesIn(macros), generated: authorship?.generated });

/** A greeting on a card, while it is edited. `macros`: its item's, where it is one of a list. */
export const greetingVoice = (card: string, macros: NameValues | null = null): Voice =>
    voice({
        reads: 'message',
        names: namesIn(macros),
        scope: { character: card, speaker: null, persona: null, user: null },
    });

/**
 * `persona`: persona used for name macros (null: the chat's current one). `generated`: `[from, to)` ranges of
 * model-written text, whose name macros are drawn as written.
 */
export type Authorship = { persona: string | null; generated: [number, number][] };

/** Card greeting by character and id. `hash`: text hash the card operations expect. `position`: index on the card. */
export type CardGreetingRef = { character: string; id: number; position: number; hash: number };

/** A card whose greetings appear as rows. */
export type CardView = {
    character: string;
    /** `ids[k]` is the id of `greetings[k]`. */
    ids: number[];
    greetings: string[];
    hashes: number[];
    defaultPosition: number | null;
};

export type ListView = {
    target: Target | null;
    items: Item[];
    total: number;
    complete: boolean;
    current: number | null;
    /** Every card with a greeting row; a character's list includes its card even with no greetings. */
    cards: CardView[];
    /** Character new greetings are added to; null at a start where several are present, or none. */
    addsTo: string | null;
    chatOpen: boolean;
};

export type CountsView = { counts: Record<string, number> };

/** The shared-document part of a card's greeting text, in `EditsView`. */
export const greetingPart = (character: string, id: number) => `${character}/${id}`;

/**
 * `includes`: per greeting part, the newest page edit id its stored text contains. `undo`, `redo`: greeting parts
 * with steps to undo or redo, next first.
 */
export type EditsView = { includes: Record<string, string>; undo: string[]; redo: string[] };

/** A `swipes.add`'s outcome: the added greeting's id, or why its text is held (`same`: the duplicated greeting's id). */
export type AddOutcome = { stored: string; id: number } | { same: number } | { blank: true };

export type MatchesView = {
    query: string;
    matches: Record<string, number[]> | null;
    checked: number;
    total: number;
};

const id = v.pipe(v.number(), v.integer(), v.minValue(0));
const hash = v.pipe(v.number(), v.finite());
const character = characterId;

export const actions = {
    'swipes.open': v.object({ target }),
    'swipes.close': v.object({}),
    'swipes.search': v.object({ query: v.string() }),
    'swipes.greeting': v.variant('op', [
        v.object({ op: v.literal('delete'), character, id, hash }),
        v.object({
            op: v.literal('move'),
            character,
            id,
            hash,
            side: v.picklist(['before', 'after']),
            target: id,
            targetHash: hash,
        }),
        v.object({ op: v.literal('default'), character, id, hash }),
        v.object({ op: v.literal('undefault'), character, id, hash }),
    ]),
    // Writes a card greeting's text as a shared document (`documentWrite`; `WriteOutcome`, `same` naming the
    // duplicated greeting's id).
    'swipes.write': v.object({ character, id, ...documentWrite }),
    // Adds a greeting to the list's `addsTo` card (`AddOutcome`); `change`: the page's id for its first edit, which
    // `EditsView.includes` then reports for the new greeting.
    'swipes.add': v.object({ character, text: v.string(), change: v.pipe(v.string(), v.minLength(1)) }),
    // Undoes or redoes the tab's newest write to the greeting's text, merged over later edits. `edit`: the editing of it
    // going on (`documentWrite`), which canceling takes back with this in it.
    'swipes.undo': v.object({ character, id, edit: v.optional(v.string()) }),
    // Takes back an editing of the greeting's text (`documentCancel`, `CancelOutcome`), and ends one.
    'swipes.cancel': v.object({ character, id, ...documentCancel }),
    'swipes.finish': v.object({ character, id, edit: v.string() }),
    'swipes.redo': v.object({ character, id, edit: v.optional(v.string()) }),
    'swipes.move': v.object({
        nodeId: v.pipe(v.string(), v.minLength(1)),
        side: v.picklist(['before', 'after']),
        target: v.pipe(v.string(), v.minLength(1)),
    }),
} satisfies ActionSchemas;

export type GreetingOp = v.InferOutput<(typeof actions)['swipes.greeting']>;
