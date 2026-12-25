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

// `of: null`: the session has no stats selected. `all`: all of the user's chats. `oldStatsFile`: file name, in the
// user's folder, of the legacy stats file kept from before stats were counted from stored messages.
export type StatsView =
    | { of: null }
    | { of: 'all'; counts: Counts; oldStatsFile: Data | null }
    | { of: 'character'; character: string; counts: Counts };

const of = v.variant('of', [
    v.object({ of: v.literal('all') }),
    v.object({ of: v.literal('character'), character: v.pipe(v.string(), v.regex(/^\d+$/)) }),
]);

export const actions = {
    'usageStats.open': of,
} satisfies ActionSchemas;

export type StatsOf = v.InferOutput<typeof of>;

// For non-tab callers: answers the same `Stats` that `usageStats.open` would show.
export const queries = {
    'usageStats.get': of,
} satisfies ActionSchemas;

export type Stats = Exclude<StatsView, { of: null }>;
