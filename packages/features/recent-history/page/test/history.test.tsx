import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { byRole, nameOf, press, theOne } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import type { Chat } from '@st/protocol';
import { data } from '@st/protocol/test-data';
import { VIEW } from '../../protocol.ts';
import type { Entry, ListView, Message, Of } from '../../protocol.ts';
import { RecentHistory } from '../RecentHistory.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const chat: Chat = {
    history: '7',
    name: null,
    people: [{ id: '1', name: data('Ivy') }],
    picture: { images: [{ url: '/thumbnail/ivy', still: null }], collage: false },
};
const message = (nodeId: string, said: string): Message => ({
    nodeId,
    text: data(said),
    name: data('Ivy'),
    role: 'assistant',
    date: null,
});
const entry = (id: string, said: string, others = 0): Entry => ({
    id,
    chat,
    message: message(`n-${id}`, said),
    bookmarks: [],
    current: id === 'a',
    split: others === 0 ? null : { number: 3 },
    others,
});

function mount(first: ListView) {
    const [view, setView] = createSignal<ListView>(first);
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            if (type === 'recentHistory.expand')
                setView({
                    ...view(),
                    ends: {
                        b: { states: [{ chat, message: message('n-b2', 'other end'), bookmarks: [] }], more: false },
                    },
                });
            if (type === 'recentHistory.open') setView({ ...view(), of: (payload as { of: Of }).of });
            return { ok: true };
        },
        view: <T,>(key: string) => (key === VIEW ? view : () => undefined) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const went: [string, string | null][] = [];
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <TabProvider
                value={{
                    id: 'history',
                    session: () => 's',
                    client,
                    active: () => true,
                    openPage: async () => ({ error: 'no tabs' }),
                }}
            >
                {toElement(
                    viewOf(RecentHistory, {
                        old: {
                            go: async (to, nodeId) => {
                                went.push([to.history, nodeId]);
                                return null;
                            },
                            animatedThumbnails: () => false,
                        },
                        importMessages: async () => null,
                    }),
                )}
            </TabProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, went };
}

const LIST: ListView = {
    of: 'line',
    search: '',
    character: null,
    pinned: [],
    entries: [entry('a', 'now here'), entry('b', 'branched', 1)],
    ends: {},
    more: false,
    bound: true,
    chatOpen: true,
};

test('lists where one can go on from here, the current state marked Now', () => {
    const { host } = mount(LIST);
    expect(byRole(host, 'tab').map(nameOf)).toEqual(['From here', 'Everything']);
    const grid = theOne(host, 'treegrid', 'From here');
    const rows = byRole(grid, 'row');
    expect(rows.map((row) => row.querySelector('[data-part=title]')?.textContent)).toEqual([
        'Now',
        '+1 other ending after message 3',
    ]);
    expect(rows[0]!.textContent).toContain('Ivy: now here');
    expect(rows[1]!.getAttribute('aria-expanded')).toBe('false');
});

test('opens a line by Enter, and expands an entry into its other endings by Right', async () => {
    const { host, sent, went } = mount(LIST);
    const grid = theOne(host, 'treegrid', 'From here');
    grid.focus();
    press(grid, 'ArrowDown');
    press(grid, 'Enter');
    await vi.waitFor(() => expect(went).toEqual([['7', 'n-b']]));
    press(grid, 'ArrowRight');
    await vi.waitFor(() =>
        expect(sent).toContainEqual({ type: 'recentHistory.expand', payload: { id: 'b', open: true } }),
    );
    await vi.waitFor(() => expect(byRole(grid, 'row').at(-1)!.textContent).toContain('other end'));
});

test('switches to everything, saying who is there in each', async () => {
    const { host, sent } = mount(LIST);
    press(theOne(host, 'tab', 'From here'), 'ArrowRight');
    await vi.waitFor(() => expect(sent).toContainEqual({ type: 'recentHistory.open', payload: { of: 'all' } }));
    const grid = await vi.waitFor(() => theOne(host, 'treegrid', 'Everything'));
    expect(byRole(grid, 'row')[0]!.querySelector('[data-part=title]')?.textContent).toBe('Ivy · Now');
});
