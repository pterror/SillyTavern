import { expect, test } from 'vite-plus/test';
import type { Data } from '@st/protocol/text';
import type { ActionContext, User } from '@st/server-ui';
import { RUNNING_VIEW } from './protocol.ts';
import { repliesFeature } from './server.ts';
import type { Ports } from './server.ts';

const user: User = { handle: 'u', directories: { root: '/u' } };
const tab = (session: string, tree: string | null = '7'): ActionContext => ({
    user,
    session,
    actsFor: session,
    device: null,
    chat: tree === null ? null : { tree },
    upload: null,
});
const round = (id: string, session: string | null) => ({
    id,
    session,
    asked: `asked-${id}`,
    turn: 0,
    type: 'normal',
    after: null,
    into: null,
    speaker: { id: '3', avatar: 'ada.png', name: 'Ada' },
    waiting: ['4'],
    text: null,
    reasoning: '' as Data,
    error: null,
    unsent: null,
    unsaved: false,
});

function feature() {
    const automatic = new Map<string, string>();
    const stopped: string[] = [];
    const ports: Ports = {
        running: async ({ chat }) => (chat?.tree === '7' ? [round('r1', 'a')] : []),
        start: async (_context, { history }) => (history === '7' ? { round: 'r2', isStored: true } : null),
        failed: async () => [],
        deleteFailed: async () => {},
        failedAnswer: () => Promise.reject(new Error('not asked')),
        dismiss: (_user, id) => id === 'r1',
        save: async () => null,
        stop: async (_user, id) => {
            stopped.push(id);
            return id === 'r1';
        },
        prompt: () => Promise.reject(new Error('not asked')),
        promptOf: () => Promise.reject(new Error('not asked')),
        quiet: () => Promise.reject(new Error('not asked')),
        automatic: {
            in: async ({ actsFor, chat }) => chat !== null && automatic.get(actsFor) === chat.tree,
            start: async ({ actsFor, chat }) => {
                if (chat) automatic.set(actsFor, chat.tree);
            },
            stop: (session) => void automatic.delete(session),
        },
    };
    const made = repliesFeature(ports);
    const read = made.views[RUNNING_VIEW];
    const stop = made.actions['replies.stop'];
    const setAutomatic = made.actions['replies.automatic'];
    if (!read || !stop || !setAutomatic) throw new Error('incomplete feature');
    return { made, read, stop, setAutomatic, stopped };
}

test('every tab in the chat sees its running replies, and which of them it asked for', async () => {
    const { read } = feature();
    const { session: _session, ...shown } = round('r1', 'a');
    expect(await read(tab('a'))).toEqual({ rounds: [{ ...shown, here: true }], automatic: false });
    expect(await read(tab('b'))).toEqual({ rounds: [{ ...shown, here: false }], automatic: false });
    expect(await read(tab('b', '8'))).toEqual({ rounds: [], automatic: false });
    expect(await read(tab('b', null))).toEqual({ rounds: [], automatic: false });
});

test('any tab stops a reply; one that ended is refused', async () => {
    const { stop, stopped } = feature();
    expect(await stop(tab('b'), { round: 'r1' })).toEqual({ changed: [RUNNING_VIEW] });
    expect(await stop(tab('b'), { round: 'r2' })).toMatchObject({ rejected: 'The reply already ended.' });
    expect(stopped).toEqual(['r1', 'r2']);
});

test('automatic replies are of one tab in one chat, until it closes', async () => {
    const { made, read, setAutomatic } = feature();
    expect(await setAutomatic(tab('a', null), { on: true })).toMatchObject({
        rejected: 'Open a tab with messages first.',
    });
    await setAutomatic(tab('a'), { on: true });
    expect(await read(tab('a'))).toMatchObject({ automatic: true });
    expect(await read(tab('a', '8'))).toMatchObject({ automatic: false });
    expect(await read(tab('b'))).toMatchObject({ automatic: false });
    made.sessionClosed('a');
    expect(await read(tab('a'))).toMatchObject({ automatic: false });
    await setAutomatic(tab('a'), { on: true });
    await setAutomatic(tab('a'), { on: false });
    expect(await read(tab('a'))).toMatchObject({ automatic: false });
});
