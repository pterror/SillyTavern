import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

// Character list page tab. The list is read through the character repository's routes, and its state lives in the tab
// session's view settings (`character_list/…`).
export const PAGE: PageSpec = { id: 'characters', actsOnChat: false };

export const LISTS = ['characters', 'personas'] as const;
export type List = (typeof LISTS)[number];

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));

const characters = v.pipe(v.array(id), v.minLength(1));

// What goes along with characters. `alone`, `afterOthers`: those groups of `Linked`. Every other state is named, and
// takes all that follows it: `at` null is a start.
export const along = v.object({
    alone: v.optional(v.boolean(), false),
    afterOthers: v.optional(v.boolean(), false),
    states: v.optional(v.array(v.object({ history: id, at: v.nullable(v.pipe(v.string(), v.minLength(1))) })), []),
    lorebooks: v.optional(v.array(id), []),
});
export type Along = v.InferOutput<typeof along>;

export const actions = {
    // To the recycle bin, all of them or, if one is gone, none. `keepPictures`: states that stay go on showing them.
    // Without `along`, nothing is deleted if the characters are in any states (`Deleted`).
    'characters.delete': v.object({
        characters,
        along: v.optional(along),
        keepPictures: v.optional(v.boolean(), true),
    }),
    // Puts the character in these lists and takes it out of the others.
    'characters.listed': v.object({ character: id, lists: v.pipe(v.array(v.picklist(LISTS)), v.minLength(1)) }),
} satisfies ActionSchemas;

export const queries = {
    // `Linked`: what could go along with the characters.
    'characters.linked': v.object({ characters }),
} satisfies ActionSchemas;

// `messages`: the states but the starts. `atLeast`: there may be more of both; `moreBytes`: than `bytes`.
export type Group = { states: number; messages: number; atLeast: boolean; bytes: number; moreBytes: boolean };
export type Linked = {
    // Nobody else was ever in these.
    alone: Group;
    // Nobody else is in these, but they follow from states someone else was in.
    afterOthers: Group;
    // Others are in these too, or in what follows them. `states`: null if not counted.
    shared: { histories: string[]; states: number | null };
    // `others`: something else uses it too.
    lorebooks: { id: string; name: Data; others: boolean }[];
    // False while the server still works out who is where; what isn't known yet is in `shared`.
    settled: boolean;
};

// The outcome of `characters.delete`. `linked`: what could go along, if `along` was left out and there is any, or if it
// asked for a group while `linked` wasn't `settled`.
export type Deleted = { done: boolean; linked: Linked | null };
