import { expect, test } from 'vite-plus/test';
import * as v from 'valibot';
import { VIEW, actions } from './protocol.ts';
import type { StatsView } from './protocol.ts';
import { usageStatsArea } from './server.ts';
import type { Ports, Stored } from './server.ts';
import type { ActionContext, User } from '@st/server-ui';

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
        character: async (_user, avatar) => {
            statsQueries.push(avatar);
            return avatar === 'rex.png' ? stored({ userMsgs: 1, charMsgs: 1, swipes: 0 }) : stored({ userMsgs: 0 });
        },
        oldStatsFile: async () => 'stats.pre-derived.json',
    };
    const { area, showing } = usageStatsArea(ports);
    const user: User = { handle: 'u', directories: { root: '/u' } };
    const context = (session: string): ActionContext => ({
        user,
        session,
        device: null,
        chat: null,
        upload: null,
    });
    const act = (type: string, payload: unknown, session = 's') => area.actions[type]!(context(session), payload);
    const read = async (session = 's') => (await area.views[VIEW]!(context(session))) as StatsView;
    return { area, showing, act, read, statsQueries };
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

test("reads only a character's stats by its avatar", async () => {
    const { act, read, statsQueries } = stand();
    await act('usageStats.open', { of: 'character', avatar: 'rex.png' });
    const view = await read();
    expect(view).toMatchObject({
        of: 'character',
        avatar: 'rex.png',
        counts: { userMessages: 1, characterMessages: 1 },
    });
    expect(statsQueries).toEqual(['rex.png']);
});

test('keeps visible stats per tab and clears them on close', async () => {
    const { area, act, read, showing } = stand();
    expect(await read()).toEqual({ of: null });
    await act('usageStats.open', { of: 'all' }, 'a');
    await act('usageStats.open', { of: 'character', avatar: 'cara.png' }, 'b');
    expect((await read('a')).of).toBe('all');
    expect((await read('b')).of).toBe('character');
    expect(showing('/u')).toBe(true);
    expect(showing('/other')).toBe(false);
    expect(await act('usageStats.close', {}, 'a')).toEqual({ changed: [VIEW] });
    expect(await read('a')).toEqual({ of: null });
    area.sessionClosed('b');
    expect(await read('b')).toEqual({ of: null });
    expect(showing('/u')).toBe(false);
});

test('validates the show target', () => {
    const open = actions['usageStats.open'];
    expect(v.safeParse(open, { of: 'all' }).success).toBe(true);
    expect(v.safeParse(open, { of: 'character', avatar: 'rex.png' }).success).toBe(true);
    expect(v.safeParse(open, { of: 'character', avatar: '' }).success).toBe(false);
    expect(v.safeParse(open, { of: 'character' }).success).toBe(false);
    expect(v.safeParse(open, {}).success).toBe(false);
});

test('responds to a stats request like a show without a tab', async () => {
    const { area, showing } = stand();
    const user: User = { handle: 'u', directories: { root: '/u' } };
    const statsQuery = area.queries['usageStats.get']!;
    expect(v.safeParse(statsQuery.schema, { of: 'all' }).success).toBe(true);
    expect(v.safeParse(statsQuery.schema, { of: 'character' }).success).toBe(false);
    expect(await statsQuery.run({ user }, { of: 'all' })).toMatchObject({
        of: 'all',
        counts: { userMessages: 3, characterMessages: 3 },
        oldStatsFile: 'stats.pre-derived.json',
    });
    expect(await statsQuery.run({ user }, { of: 'character', avatar: 'rex.png' })).toMatchObject({
        of: 'character',
        avatar: 'rex.png',
        counts: { userMessages: 1 },
    });
    expect(showing('/u')).toBe(false);
});
