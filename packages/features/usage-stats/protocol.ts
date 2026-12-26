import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

export const PAGE: PageSpec = { id: 'usageStats', actsOnChat: false };

export const VIEW = 'usageStats.stats';

// Times are milliseconds since the epoch, durations milliseconds.
export type Counts = {
    firstChat: number | null;
    generationMs: number;
    repliesWithoutTime: number;
    userMessages: number;
    // Each reply counts once, regardless of its number of swipes.
    characterMessages: number;
    userWords: number;
    characterWords: number;
    swipes: number;
};

// `all`: all of the user's messages, which a session shows until told otherwise. `oldStatsFile`: file name, in the
// user's folder, of the legacy stats file kept from before stats were counted from stored messages.
export type Stats =
    | { of: 'all'; counts: Counts; oldStatsFile: Data | null }
    | { of: 'character'; character: string; counts: Counts };

export type Total = { count: number; approximate: boolean };
export type Ranked = { name: string; value: number };
// Of the library, for `scripts/stats.js`. The lists have the highest `value` first: for `tags` the number of characters
// and histories that have the tag, for `added` and `chatted` a time, for the others bytes.
export type Figures = {
    totals: { characters: Total; histories: Total; favoriteCharacters: Total; favoriteHistories: Total };
    tags: Ranked[];
    added: Ranked[];
    chatted: Ranked[];
    byDataSize: Ranked[];
    byChatSize: Ranked[];
};

const of = v.variant('of', [
    v.object({ of: v.literal('all') }),
    v.object({ of: v.literal('character'), character: v.pipe(v.string(), v.regex(/^\d+$/)) }),
]);

export const actions = {
    'usageStats.open': of,
} satisfies ActionSchemas;

export type StatsOf = v.InferOutput<typeof of>;

// For non-tab callers.
export const queries = {
    // Answers the same `Stats` that `usageStats.open` would show.
    'usageStats.get': of,
    // Answers `Figures`.
    'usageStats.library': v.object({ limit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)) }),
} satisfies ActionSchemas;
