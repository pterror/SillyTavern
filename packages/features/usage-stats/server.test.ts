import { expect, test } from 'vite-plus/test';
import * as v from 'valibot';
import { VIEW, actions } from './protocol.ts';
import type { Stats } from './protocol.ts';
import { usageStatsFeature } from './server.ts';
import type { Ports, Stored } from './server.ts';
import type { ActionContext, User } from '@st/server-ui';
import { data } from '@st/protocol/test-data';

const stored = (over: Partial<Stored> = {}): Stored => ({
    userMsgs: 3,
    charMsgs: 5,
    userWords: 30,
    charWords: 80,
    swipes: 2,
    genMs: 9000,
    genUnknown: 1,
    firstUserAt: 1000,
    ...over,
});

function stand() {
    const statsQueries: string[] = [];
    const ports: Ports = {
        totals: async () => {
            statsQueries.push('totals');
            return stored();
        },
        character: async (_user, character) => {
            statsQueries.push(character);
            return character === '7' ? stored({ userMsgs: 1, charMsgs: 1, swipes: 0 }) : stored({ userMsgs: 0 });
        },
        oldStatsFile: async () => data('stats.pre-derived.json'),
        figures: () => Promise.reject(new Error('not asked for')),
    };
    const { feature } = usageStatsFeature(ports);
    const user: User = { handle: 'u', directories: { root: '/u' } };
    const context = (session: string): ActionContext => ({
        user,
        session,
        actsFor: session,
        device: null,
        chat: null,
        upload: null,
    });
    const act = (type: string, payload: unknown, session = 's') => feature.actions[type]!(context(session), payload);
    const read = async (session = 's') => (await feature.views[VIEW]!(context(session))) as Stats;
    return { feature, act, read, statsQueries };
}

test('counts totals once per reply across swipes', async () => {
    const { act, read } = stand();
    expect(await act('usageStats.open', { of: 'all' })).toEqual({ changed: [VIEW], opensViews: [VIEW] });
    expect(await read()).toEqual({
        of: 'all',
        counts: {
            firstChat: 1000,
            generationMs: 9000,
            repliesWithoutTime: 1,
            userMessages: 3,
            characterMessages: 3,
            userWords: 30,
            characterWords: 80,
            swipes: 2,
        },
        oldStatsFile: 'stats.pre-derived.json',
    });
});

test("reads only a character's stats by its id", async () => {
    const { act, read, statsQueries } = stand();
    await act('usageStats.open', { of: 'character', character: '7' });
    const view = await read();
    expect(view).toMatchObject({
        of: 'character',
        character: '7',
        counts: { userMessages: 1, characterMessages: 1 },
    });
    expect(statsQueries).toEqual(['7']);
});

test('keeps the stats each tab shows', async () => {
    const { act, read } = stand();
    expect((await read()).of).toBe('all');
    expect(await act('usageStats.open', { of: 'all' }, 'a')).toEqual({ changed: [VIEW], opensViews: [VIEW] });
    await act('usageStats.open', { of: 'character', character: '8' }, 'b');
    expect((await read('a')).of).toBe('all');
    expect((await read('b')).of).toBe('character');
});

test('validates the show target', () => {
    const open = actions['usageStats.open'];
    expect(v.safeParse(open, { of: 'all' }).success).toBe(true);
    expect(v.safeParse(open, { of: 'character', character: '7' }).success).toBe(true);
    expect(v.safeParse(open, { of: 'character', character: 'rex.png' }).success).toBe(false);
    expect(v.safeParse(open, { of: 'character' }).success).toBe(false);
    expect(v.safeParse(open, {}).success).toBe(false);
});

test('responds to a stats request like a show without a tab', async () => {
    const { feature } = stand();
    const user: User = { handle: 'u', directories: { root: '/u' } };
    const statsQuery = feature.queries['usageStats.get']!;
    const asking = { user, tab: null, signal: new AbortController().signal };
    expect(v.safeParse(statsQuery.schema, { of: 'all' }).success).toBe(true);
    expect(v.safeParse(statsQuery.schema, { of: 'character' }).success).toBe(false);
    expect(await statsQuery.run(asking, { of: 'all' })).toMatchObject({
        of: 'all',
        counts: { userMessages: 3, characterMessages: 3 },
        oldStatsFile: 'stats.pre-derived.json',
    });
    expect(await statsQuery.run(asking, { of: 'character', character: '7' })).toMatchObject({
        of: 'character',
        character: '7',
        counts: { userMessages: 1 },
    });
});
