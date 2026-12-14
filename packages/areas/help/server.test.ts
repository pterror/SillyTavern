import { expect, test } from 'vite-plus/test';
import { PANEL_VIEW } from './protocol.ts';
import { helpArea, topicNamed } from './server.ts';
import type { ActionContext, User, ViewContext } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };
const tab = (session: string): ActionContext => ({
    user,
    session,
    actsFor: session,
    device: null,
    chat: null,
    upload: null,
});

function stand() {
    const area = helpArea();
    const run = (type: string, context: ActionContext, payload: unknown) => {
        const action = area.actions[type];
        if (!action) throw new Error(`no ${type}`);
        return action(context, payload);
    };
    const read = (key: string, context: ViewContext) => {
        const reader = area.views[key];
        if (!reader) throw new Error(`no ${key}`);
        return reader(context) as Promise<unknown>;
    };
    return { area, run, read };
}

test('maps every topic name to its topic, else the overview', () => {
    const cases: Record<string, string> = {
        format: 'format',
        formatting: 'format',
        formats: 'format',
        'chat formatting': 'format',
        '2': 'format',
        hotkeys: 'hotkeys',
        hotkey: 'hotkeys',
        '3': 'hotkeys',
        help: 'overview',
        overview: 'overview',
        ' HOTKEYS ': 'hotkeys',
        nonsense: 'overview',
        '': 'overview',
    };
    for (const [name, topic] of Object.entries(cases)) expect(topicNamed(name), name).toBe(topic);
});

test("shows the named topic in the help's tab alone", async () => {
    const { run, read } = stand();
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ topic: 'overview' });
    const opened = await run('help.open', tab('a'), { name: 'hotkey' });
    expect(opened).toEqual({ changed: [PANEL_VIEW], opensViews: [PANEL_VIEW] });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ topic: 'hotkeys' });
    expect(await read(PANEL_VIEW, tab('b'))).toEqual({ topic: 'overview' });
});

test('shows the topic picked or named again', async () => {
    const { run, read } = stand();
    await run('help.open', tab('a'), { name: 'format' });
    expect(await run('help.setTopic', tab('a'), { topic: 'hotkeys' })).toEqual({ changed: [PANEL_VIEW] });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ topic: 'hotkeys' });
    await run('help.open', tab('a'), { name: '' });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ topic: 'overview' });
});

test("keeps each tab's topic until the tab goes away", async () => {
    const { run, read } = stand();
    const sessions = Array.from({ length: 100 }, (_, i) => `t${i}`);
    for (const session of sessions) await run('help.open', tab(session), { name: 'hotkeys' });
    for (const session of sessions) expect(await read(PANEL_VIEW, tab(session))).toEqual({ topic: 'hotkeys' });
});

test('drops the topic of a closed tab', async () => {
    const { area, run, read } = stand();
    await run('help.open', tab('a'), { name: 'hotkeys' });
    area.sessionClosed('a');
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ topic: 'overview' });
});
