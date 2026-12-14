import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

export const PAGE: PageSpec = { id: 'usageStats', actsOnChat: false };

export const VIEW = 'usageStats.stats';

// Times are milliseconds since the epoch, durations milliseconds.
export type Counts = {
    firstChat: number | null;
    generationMs: number;
    repliesWithoutTime: number;
    userMessages: number;
    // Character replies, each counted once however many alternatives it has.
    characterMessages: number;
    userWords: number;
    characterWords: number;
    swipes: number;
};

// `of` null: the tab's session names no stats to show. `all`: every chat of the user's. `oldStatsFile`: the stats file
// kept from before the stats were counted from the stored messages, by its name in the user's folder.
export type StatsView =
    | { of: null }
    | { of: 'all'; counts: Counts; oldStatsFile: string | null }
    | { of: 'character'; avatar: string; counts: Counts };

const of = v.variant('of', [
    v.object({ of: v.literal('all') }),
    v.object({ of: v.literal('character'), avatar: v.pipe(v.string(), v.minLength(1)) }),
]);

export const actions = {
    'usageStats.open': of,
} satisfies ActionSchemas;

export type StatsOf = v.InferOutput<typeof of>;

// For a caller that isn't a tab: the stats a show of the same would show, as a `Stats`.
export const queries = {
    'usageStats.get': of,
} satisfies ActionSchemas;

export type Stats = Exclude<StatsView, { of: null }>;
