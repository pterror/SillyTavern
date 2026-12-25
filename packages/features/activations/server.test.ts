import { expect, test } from 'vite-plus/test';
import { EMPTY_NAME_STYLES } from '@st/protocol/name-styles';
import type { ActionContext, User } from '@st/server-ui';
import type { Data } from '@st/protocol/text';
import { BROUGHT_VIEW, PREVIEW_VIEW } from './protocol.ts';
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

test("a preview's answer carries the preview of the message, in the tab that asked", async () => {
    const feature = activationsFeature({
        panel: async () => ({ entries: [], cut: [] }),
        nameStylesOf: async () => EMPTY_NAME_STYLES,
    });
    const preview = feature.actions['activations.preview'];
    const read = feature.views[PREVIEW_VIEW];
    if (!preview || !read) throw new Error('no preview');
    expect(await preview(tab('a'), { message: 'm1' })).toEqual({ changed: [], opensViews: [PREVIEW_VIEW] });
    expect(await read(tab('a'))).toMatchObject({ message: 'm1' });
    expect(await read(tab('b'))).toMatchObject({ message: null });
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
