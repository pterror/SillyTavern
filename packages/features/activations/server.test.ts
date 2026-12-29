import { expect, test } from 'vite-plus/test';
import { EMPTY_NAME_STYLES } from '@st/protocol/name-styles';
import type { ActionContext, User } from '@st/server-ui';
import type { Data } from '@st/protocol/text';
import { BROUGHT_VIEW } from './protocol.ts';
import type { BroughtView, PanelEntry } from './protocol.ts';
import { activationsFeature } from './server.ts';

const user: User = { handle: 'u', directories: { root: '/u' } };
const tab = (session: string): ActionContext => ({
    user,
    session,
    actsFor: session,
    device: null,
    chat: null,
    upload: null,
});

test('where the entries a word set off open: each once, without those that are gone', async () => {
    const used = [{ book: '1', entry: '10' }, null, { book: '1', entry: '10' }, { book: '2', entry: '20' }];
    const feature = activationsFeature({
        panel: async () => null,
        openers: async (_user, message, at) => (message === 'm1' ? at.map((place) => used[place] ?? null) : []),
        nameStylesOf: async () => EMPTY_NAME_STYLES,
    });
    const { run } = feature.queries['activations.openers']!;
    const asks = { user, tab: null, signal: new AbortController().signal };
    expect(await run(asks, { message: 'm1', at: [0, 1, 2, 3] })).toEqual([used[0], used[3]]);
    expect(await run(asks, { message: 'm2', at: [0] })).toEqual([]);
});

test('selected messages bring up what was used for them and what a word in them set off', async () => {
    const entry = (name: string, message: string | null): PanelEntry => ({
        label: { thing: null, text: name as Data },
        world: { thing: null, text: 'World' as Data },
        start: '',
        open: { book: '1', entry: name },
        reason: message === null ? 'always' : 'key',
        keys: message === null ? [] : [{ key: 'k' as Data, where: [{ message, spans: [[0, 1]] }] }],
        via: [],
    });
    const panels: Record<string, PanelEntry[]> = {
        r1: [entry('always', null), entry('of m1', 'm1')],
        r2: [entry('always', null), entry('of m1', 'm1'), entry('of m2', 'm2')],
    };
    const feature = activationsFeature({
        panel: async (_user, message) => ({ entries: panels[message] ?? [], cut: [] }),
        openers: async () => [],
        nameStylesOf: async () => EMPTY_NAME_STYLES,
    });
    const brought = async (messages: string[]) => {
        await feature.actions['activations.select']!(tab('a'), { messages, replies: ['r1', 'r2'] });
        const view = (await feature.views[BROUGHT_VIEW]!(tab('a'))) as BroughtView;
        return view.entries.map((each) => each.label.text);
    };
    expect(await brought(['m1'])).toEqual(['of m1']);
    expect(await brought(['m1', 'm2'])).toEqual(['of m1', 'of m2']);
    expect(await brought(['r1'])).toEqual(['always', 'of m1']);
    expect(await brought([])).toEqual([]);
});
