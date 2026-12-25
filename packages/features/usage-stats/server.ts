import { actions, queries, VIEW } from './protocol.ts';
import type { Counts, StatsOf, StatsView, Stats } from './protocol.ts';
import { defineFeature, sessionState } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { Data } from '@st/protocol/text';

// Store counts: `charMsgs` counts every swipe of a reply, `swipes` every swipe past the first. Times are milliseconds
// since the epoch; `genMs` is milliseconds.
export type Stored = {
    userMsgs: number;
    charMsgs: number;
    userWords: number;
    charWords: number;
    swipes: number;
    genMs: number;
    genUnknown: number;
    firstUserAt: number | null;
};

export type Ports = {
    totals(user: User): Promise<Stored>;
    // Zero counts for an unknown character.
    character(user: User, character: string): Promise<Stored>;
    oldStatsFile(user: User): Promise<Data | null>;
};

export const countsOf = (stored: Stored): Counts => ({
    firstChat: stored.firstUserAt,
    generationMs: stored.genMs,
    repliesWithoutTime: stored.genUnknown,
    userMessages: stored.userMsgs,
    characterMessages: stored.charMsgs - stored.swipes,
    userWords: stored.userWords,
    characterWords: stored.charWords,
    swipes: stored.swipes,
});

export function usageStatsFeature(ports: Ports) {
    const shown = sessionState('usageStats', actions['usageStats.open']);

    const statsOf = async (user: User, of: StatsOf): Promise<Stats> => {
        if (of.of === 'character') {
            return { of: 'character', character: of.character, counts: countsOf(await ports.character(user, of.character)) };
        }
        const [totals, oldStatsFile] = await Promise.all([ports.totals(user), ports.oldStatsFile(user)]);
        return { of: 'all', counts: countsOf(totals), oldStatsFile };
    };

    const read = async ({ user, session }: ViewContext): Promise<StatsView> => {
        const of = shown.get(session);
        return of ? statsOf(user, of) : { of: null };
    };

    const feature = defineFeature({
        schemas: actions,
        views: { [VIEW]: read },
        querySchemas: queries,
        queries: {
            'usageStats.get': async ({ user }, of) => statsOf(user, of),
        },
        state: shown,
        actions: {
            'usageStats.open': async ({ session }, of) => {
                shown.set(session, of);
                return { changed: [VIEW], opensViews: [VIEW] };
            },
        },
    });

    return { feature };
}
