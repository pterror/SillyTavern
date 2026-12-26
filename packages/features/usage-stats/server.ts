import { actions, queries, VIEW } from './protocol.ts';
import type { Counts, Figures, StatsOf, Stats } from './protocol.ts';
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
    figures(user: User, limit: number): Promise<Figures>;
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
            return {
                of: 'character',
                character: of.character,
                counts: countsOf(await ports.character(user, of.character)),
            };
        }
        const [totals, oldStatsFile] = await Promise.all([ports.totals(user), ports.oldStatsFile(user)]);
        return { of: 'all', counts: countsOf(totals), oldStatsFile };
    };

    const read = ({ user, session }: ViewContext): Promise<Stats> => statsOf(user, shown.get(session) ?? { of: 'all' });

    const feature = defineFeature({
        schemas: actions,
        views: { [VIEW]: read },
        querySchemas: queries,
        queries: {
            'usageStats.get': async ({ user }, of) => statsOf(user, of),
            'usageStats.library': ({ user }, { limit }) => ports.figures(user, limit),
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
