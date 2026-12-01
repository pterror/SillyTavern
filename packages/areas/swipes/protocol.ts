import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';

export const LIST_VIEW = 'swipes.list';
export const COUNTS_VIEW = 'swipes.counts';
export const MATCHES_VIEW = 'swipes.matches';
export const VIEWS = [LIST_VIEW, COUNTS_VIEW, MATCHES_VIEW] as const;

const target = v.union([
    v.object({ message: v.pipe(v.string(), v.minLength(1)) }),
    v.object({ firstMessage: v.literal(true) }),
    v.object({ greetings: v.pipe(v.string(), v.minLength(1)) }),
]);

export type Target = v.InferOutput<typeof target>;

const tokenizer = v.looseObject({ api: v.pipe(v.string(), v.minLength(1)) });

export type TokenizerState = v.InferOutput<typeof tokenizer>;

export type Item = {
    id: string;
    index: number;
    text: string;
    name: string;
    role: 'user' | 'assistant' | 'system';
    date: string | number | null;
    nodeId: string | null;
    /** the card greeting it is (a stored opening: the one it is linked to), on the card of its character */
    card: CardGreetingRef | null;
    /** the open chat's opening that is this greeting, by its node id (null for a card greeting no stored opening holds); null when the chat offers none */
    inChat: { nodeId: string | null } | null;
    /** the values of the name macros it draws, by each macro's source, with what the mentions among them say */
    macros: MacroValues | null;
    /** who wrote it, as its macros are drawn; none for a text whose macros are all drawn from the list's scope */
    authorship: Authorship | null;
};

/** name macros' values, by each macro's source, with what the mentions of the persona and the character say */
type MemberAbout = { avatar: string; name: string; about: string };

export type MacroValues = {
    values: Record<string, string | null>;
    about?: { user?: string; char?: string | MemberAbout[]; group?: MemberAbout[] };
};

/**
 * the persona its name macros are filled in with (null for the chat's now) and the ranges `[from, to)` of its text a
 * model wrote, whose name macros are drawn as written
 */
export type Authorship = { persona: string | null; generated: [number, number][] };

/** a card greeting by its character and id, with its text's hash as the card's operations take it, at `position` of its card */
export type CardGreetingRef = { avatar: string; id: number; position: number; hash: number };

/** a card the list's rows are greetings of */
export type CardView = {
    avatar: string;
    /** `ids[k]` the id of `greetings[k]` */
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
    /** every card a row is a greeting of; a character's list, or its chat's, has its card even with no greetings */
    cards: CardView[];
    /** the card a new greeting is added to; null for a group's first message */
    addsTo: string | null;
    chatOpen: boolean;
};

export type CountsView = { counts: Record<string, number> };

export type MatchesView = {
    query: string;
    matches: Record<string, number[]> | null;
    checked: number;
    total: number;
};

const id = v.pipe(v.number(), v.integer(), v.minValue(0));
const hash = v.pipe(v.number(), v.finite());
const avatar = v.pipe(v.string(), v.minLength(1));

export const actions = {
    'swipes.open': v.object({ target, tokenizer: v.nullable(tokenizer) }),
    'swipes.close': v.object({}),
    'swipes.search': v.object({ query: v.string() }),
    'swipes.greeting': v.variant('op', [
        v.object({ op: v.literal('add'), avatar, text: v.pipe(v.string(), v.minLength(1)) }),
        v.object({ op: v.literal('edit'), avatar, id, hash, text: v.string() }),
        v.object({ op: v.literal('delete'), avatar, id, hash }),
        v.object({
            op: v.literal('move'),
            avatar,
            id,
            hash,
            side: v.picklist(['before', 'after']),
            target: id,
            targetHash: hash,
        }),
        v.object({ op: v.literal('default'), avatar, id, hash }),
        v.object({ op: v.literal('undefault'), avatar, id, hash }),
    ]),
    'swipes.move': v.object({
        nodeId: v.pipe(v.string(), v.minLength(1)),
        side: v.picklist(['before', 'after']),
        target: v.pipe(v.string(), v.minLength(1)),
    }),
} satisfies ActionSchemas;

export type GreetingOp = v.InferOutput<(typeof actions)['swipes.greeting']>;
