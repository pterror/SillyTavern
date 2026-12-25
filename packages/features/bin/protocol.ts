import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

export const PAGE: PageSpec = { id: 'bin', actsOnChat: false };

export const KINDS = ['character', 'history', 'line', 'lorebook', 'entry'] as const;
// `line`: a message with everything after it.
export type Kind = (typeof KINDS)[number];

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
// `message`: the first of a line, by the id the bin gives it.
export const thing = v.union([v.strictObject({ entity: id }), v.strictObject({ message: id })]);
export type Thing = v.InferOutput<typeof thing>;

// `name`: null for a thing without one. `people`: names of those present where a history or line starts. `start`: how a
// line's first message or an entry's text starts.
export type Inside = { thing: Thing; kind: Kind; name: Data | null; people: Data[]; start: Data };

// One deletion. `time`: when, in milliseconds since the epoch. `inside`: how many of each kind went along with it.
// `bytes`: approximately what all of it takes; `counting`: more is still being added to that. `cursor`: for `after`.
export type Item = Inside & {
    time: number;
    inside: Partial<Record<Kind, number>>;
    bytes: number;
    counting: boolean;
    cursor: string;
};

// Differs after each deletion for good: what a device kept from before may have what was deleted.
export const ERASED_VIEW = 'bin.erased';
export type ErasedView = string;

const limit = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500));

export const queries = {
    // `Item[]`, newest first, after the item whose `cursor` is `after`.
    'bin.list': v.object({ after: v.optional(v.nullable(v.string()), null), limit }),
    // `Inside[]`: what went along with `thing`, after the thing `after`. Null if `thing` isn't in the bin.
    'bin.contents': v.object({ thing, after: v.optional(v.nullable(thing), null), limit }),
};

export const actions = {
    // Back as it was, with what went along.
    'bin.restore': v.object({ thing }),
    // Undoes `messages.delete` in a history, given its outcome: `binned`, if anything was, comes back; then in `cut` each
    // of `moved` goes back under the message it was under, and the copies from `made.first` to `made.last` go.
    'bin.undoMessages': v.object({
        history: id,
        binned: v.nullable(thing),
        cut: v.nullable(
            v.object({
                moved: v.array(v.object({ message: v.string(), under: v.string(), after: v.nullable(v.string()) })),
                made: v.nullable(v.object({ first: v.string(), last: v.string() })),
            }),
        ),
    }),
    // Deleted for good, with what went along.
    'bin.empty': v.object({ thing }),
    'bin.emptyAll': v.object({}),
} satisfies ActionSchemas;
export type Deletion = v.InferOutput<(typeof actions)['bin.undoMessages']>;
