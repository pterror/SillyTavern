import { expect, test } from 'vite-plus/test';
import { PANEL_VIEW } from './protocol.ts';
import { helpArea, topicNamed } from './server.ts';
import type { ActionContext, User, ViewContext } from '@st/server-ui';

const user: User = { handle: 'u', directories: { root: '/u' } };
const tab = (session: string): ActionContext => ({ user, session, device: null, chat: null, upload: null });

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

test('maps every /help name to its topic, else the overview', () => {
    const cases: Record<string, string> = {
        slash: 'slash',
        commands: 'slash',
        slashes: 'slash',
        'slash commands': 'slash',
        '1': 'slash',
        format: 'format',
        formatting: 'format',
        formats: 'format',
        'chat formatting': 'format',
        '2': 'format',
        hotkeys: 'hotkeys',
        hotkey: 'hotkeys',
        '3': 'hotkeys',
        macros: 'macros',
        macro: 'macros',
        '4': 'macros',
        help: 'overview',
        overview: 'overview',
        ' SLASH ': 'slash',
        nonsense: 'overview',
        '': 'overview',
    };
    for (const [name, topic] of Object.entries(cases)) expect(topicNamed(name), name).toBe(topic);
});

test('opens help only in the tab that opened it', async () => {
    const { run, read } = stand();
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ open: false });
    const opened = await run('help.open', tab('a'), { name: 'macro' });
    expect(opened).toEqual({ changed: [], opensViews: [PANEL_VIEW] });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ open: true, topic: 'macros' });
    expect(await read(PANEL_VIEW, tab('b'))).toEqual({ open: false });
});

test('shows the requested topic on show or reopen', async () => {
    const { run, read } = stand();
    await run('help.open', tab('a'), { name: 'format' });
    expect(await run('help.setTopic', tab('a'), { topic: 'hotkeys' })).toEqual({ changed: [PANEL_VIEW] });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ open: true, topic: 'hotkeys' });
    await run('help.open', tab('a'), { name: '' });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ open: true, topic: 'overview' });
});

test('ignores topics while closed', async () => {
    const { run, read } = stand();
    expect(await run('help.setTopic', tab('a'), { topic: 'slash' })).toEqual({
        rejected: 'Help is not open.',
        changed: [PANEL_VIEW],
    });
    await run('help.open', tab('a'), { name: 'slash' });
    expect(await run('help.close', tab('a'), {})).toEqual({ changed: [PANEL_VIEW] });
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ open: false });
});

test("keeps each tab's panel until it closes or the tab goes away", async () => {
    const { run, read } = stand();
    const sessions = Array.from({ length: 100 }, (_, i) => `t${i}`);
    for (const session of sessions) await run('help.open', tab(session), { name: 'slash' });
    for (const session of sessions)
        expect(await read(PANEL_VIEW, tab(session))).toEqual({ open: true, topic: 'slash' });
});

test('drops the panel of a closed tab', async () => {
    const { area, run, read } = stand();
    await run('help.open', tab('a'), { name: 'slash' });
    area.sessionClosed('a');
    expect(await read(PANEL_VIEW, tab('a'))).toEqual({ open: false });
});
