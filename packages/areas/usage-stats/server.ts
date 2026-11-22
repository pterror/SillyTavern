import { actions, queries, VIEW } from './protocol.ts';
import type { Counts, StatsOf, StatsView, Stats } from './protocol.ts';
import { defineArea } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';

// As the store counts them: `charMsgs` counts every alternative of a reply, `swipes` the alternatives past the first
// of each; times are milliseconds since the epoch, `genMs` milliseconds.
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
    // A character that isn't stored has no messages.
    character(user: User, avatar: string): Promise<Stored>;
    oldStatsFile(user: User): Promise<string | null>;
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

export function usageStatsArea(ports: Ports) {
    // By session, until its tab is gone; `root`: the user's, to know whose writes change it.
    const openStats = new Map<string, { root: string; of: StatsOf }>();

    const statsOf = async (user: User, of: StatsOf): Promise<Stats> => {
        if (of.of === 'character') {
            return { of: 'character', avatar: of.avatar, counts: countsOf(await ports.character(user, of.avatar)) };
        }
        const [totals, oldStatsFile] = await Promise.all([ports.totals(user), ports.oldStatsFile(user)]);
        return { of: 'all', counts: countsOf(totals), oldStatsFile };
    };

    const read = async ({ user, session }: ViewContext): Promise<StatsView> => {
        const held = openStats.get(session);
        return held ? statsOf(user, held.of) : { of: null };
    };

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: read },
        querySchemas: queries,
        queries: {
            'usageStats.get': async ({ user }, of) => statsOf(user, of),
        },
        sessionClosed: (session) => {
            openStats.delete(session);
        },
        actions: {
            'usageStats.show': async ({ user, session }, of) => {
                openStats.set(session, { root: user.directories.root, of });
                return { changed: [VIEW], opensViews: [VIEW] };
            },
            'usageStats.close': async ({ session }) => {
                openStats.delete(session);
                return { changed: [VIEW] };
            },
        },
    });

    return {
        area,
        showing: (root: string): boolean => [...openStats.values()].some((held) => held.root === root),
    };
}
