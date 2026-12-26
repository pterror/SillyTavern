import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import type { ConnectionOptions } from '../src/connection.ts';
import { openSession } from '../src/session.ts';

const connections: { given: ConnectionOptions; restart: ReturnType<typeof vi.fn> }[] = [];
vi.mock('../src/connection.ts', () => ({
    openConnection(given: ConnectionOptions) {
        const connect = () => void given.hello(false).then(() => given.opened(false));
        const restart = vi.fn(connect);
        connections.push({ given, restart });
        connect();
        return { act: vi.fn(), restart, wake: vi.fn(), close: vi.fn() };
    },
}));

/** What the server is asked to start, and how it answers. */
const starts: { session: string | null; from?: string }[] = [];
const statuses: number[] = [];
const othersLocks: string[] = [];

beforeEach(() => {
    for (const list of [connections, starts, statuses, othersLocks]) list.length = 0;
    sessionStorage.clear();
    vi.stubGlobal('navigator', {
        locks: {
            query: async () => ({ held: othersLocks.map((session) => ({ name: `st-session:${session}` })) }),
            request: (_name: string, until: () => Promise<void>) => until(),
        },
    });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url === '/csrf-token') return Response.json({ token: 'csrf' });
        const status = statuses.shift() ?? 200;
        if (status !== 200) return new Response(null, { status });
        const body = JSON.parse(init!.body as string) as (typeof starts)[number];
        starts.push(body);
        const session = body.session ?? (body.from === undefined ? 'new' : `copy of ${body.from}`);
        return Response.json({ session, chat: null, account: 'someone' });
    });
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

const told = () => ({ device: () => 'device', opened: vi.fn(), lost: vi.fn(), refused: vi.fn() });

test('a tab whose session another tab holds gets a copy of it', async () => {
    sessionStorage.setItem('st:tab-session', 'a');
    othersLocks.push('a');
    const session = await openSession(told());
    expect(starts).toEqual([{ session: null, from: 'a' }]);
    expect(session.home()).toBe('copy of a');
});

test('a reload keeps its session, though its last page still holds it', async () => {
    sessionStorage.setItem('st:tab-session', 'a');
    sessionStorage.setItem('st:tab-left', 'a');
    othersLocks.push('a');
    const session = await openSession(told());
    expect(session.home()).toBe('a');
});

test('a session the server knows to be another tab’s is copied, and the connection starts over with the copy', async () => {
    sessionStorage.setItem('st:tab-session', 'a');
    const session = await openSession(told());
    const { given, restart } = connections[0]!;
    given.held();
    await vi.waitFor(() => expect(session.home()).toBe('copy of a'));
    expect(restart).toHaveBeenCalledTimes(1);
    expect(await given.hello(false)).toMatchObject({ session: 'copy of a' });
});

test('is lost until the server answers, and logged out if it refuses a token it just gave', async () => {
    vi.useFakeTimers();
    statuses.push(500, 403);
    const events = told();
    const opening = openSession(events);
    await vi.advanceTimersByTimeAsync(0);
    expect(events.lost).toHaveBeenCalled();
    expect(events.refused).not.toHaveBeenCalled();
    const retry = events.lost.mock.lastCall![0] as () => void;
    retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.refused).toHaveBeenCalledWith('login');
    expect(events.opened).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(events.opened).toHaveBeenCalledTimes(1);
    expect((await opening).home()).toBe('new');
});

test('without locks, the later of two tabs with one token leaves it and gets a copy', async () => {
    vi.stubGlobal('navigator', {});
    const heard: { type: string; token: string; loaded: number; tie: number }[] = [];
    const channels: { onmessage: (event: { data: unknown }) => void }[] = [];
    vi.stubGlobal(
        'BroadcastChannel',
        class {
            onmessage = () => {};
            constructor() {
                channels.push(this);
            }
            postMessage(data: (typeof heard)[number]) {
                heard.push(data);
            }
        },
    );
    sessionStorage.setItem('st:tab-session', 'a');
    sessionStorage.setItem('st:tab-token', 'shared');
    const session = await openSession(told());
    const mine = heard[0]!;
    channels[0]!.onmessage({ data: { ...mine, type: 'hello', loaded: mine.loaded + 5 } });
    expect(heard[1]).toMatchObject({ type: 'here', token: 'shared' });
    expect(session.home()).toBe('a');
    channels[0]!.onmessage({ data: { ...mine, type: 'here', loaded: mine.loaded - 5 } });
    await vi.waitFor(() => expect(session.home()).toBe('copy of a'));
    expect(sessionStorage.getItem('st:tab-token')).not.toBe('shared');
});

test('a browser that keeps nothing still has a session', async () => {
    const denied = () => {
        throw new Error('denied');
    };
    vi.stubGlobal('sessionStorage', { getItem: denied, setItem: denied, removeItem: denied });
    expect((await openSession(told())).home()).toBe('new');
});
