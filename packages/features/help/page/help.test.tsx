import { flush as flushSync } from 'solid-js';
import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import { PANEL_VIEW } from '../protocol.ts';
import type { PanelView } from '../protocol.ts';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { createCommands } from '@st/page/commands';
import { createFocusActions } from '@st/page/focus-actions';
import type { Command } from '@st/page/commands';
import { Help } from './Help.tsx';

const run = () => undefined;

const REGISTERED: Command[] = [
    { id: 'chat.send', label: 'Send message', category: 'Chat', keys: ['Enter'], run },
    { id: 'palette.open', label: 'Command palette', category: 'General', keys: ['ctrl+k'], run },
    { id: 'chat.regenerate', label: 'Regenerate the last reply', category: 'Chat', keys: ['ctrl+Enter'], run },
    { id: 'chat.unbound', label: 'Delete the chat', category: 'Chat', run },
    { id: 'menu.only', label: 'Copy the message', category: 'Message', run },
    { id: 'chat.swipe', label: 'Swipe right', category: 'Chat', keys: ['ArrowRight', 'shift+ArrowRight'], run },
    { id: 'tabs.keep', label: 'Stay on the tab', category: 'Editing', keys: ['ArrowLeft'], hidden: true, run },
];

// Renders Help in a tab whose session view is `panel`.
function stand() {
    const [panel, setPanel] = createSignal<PanelView>({ topic: 'overview' });
    const [active, setActive] = createSignal(true);
    const commands = createCommands();
    commands.register(REGISTERED);
    flushSync();
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            return { ok: true };
        },
        view: <T,>(key: string) => (key === PANEL_VIEW ? panel : () => undefined) as () => T | undefined,
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 1,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider
                value={{
                    client: { ...client, send: async () => ({ ok: false, error: 'not the tab' }) },
                    commands,
                    focusActions: createFocusActions(createCommands(), (text) => text),
                    t: untranslated,
                }}
            >
                <TabProvider
                    value={{
                        id: 'help',
                        session: () => 'help',
                        client,
                        active,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <Help />
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    const panelElement = () => host.querySelector<HTMLElement>('.helpPanel') as HTMLElement;
    return {
        commands,
        setPanel,
        setActive,
        sent,
        panelElement,
        dispose: () => {
            dispose();
            host.remove();
        },
    };
}

const settle = () => new Promise((resolve) => queueMicrotask(() => queueMicrotask(() => resolve(undefined))));
const flush = async () => {
    for (let i = 0; i < 5; i++) await settle();
};

const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
};

const text = (element: Element | null | undefined) => element?.textContent ?? '';
const topics = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('.helpTopic')].map((item) => item.dataset['topic']);

test('focuses the search on Ctrl+F only while its tab is the active one', () => {
    const s = stand();
    const search = s.panelElement().querySelector<HTMLInputElement>('.helpSearch')!;
    const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }));
    s.setActive(false);
    flushSync();
    press();
    expect(document.activeElement).not.toBe(search);
    s.setActive(true);
    flushSync();
    press();
    expect(document.activeElement).toBe(search);
    s.dispose();
});

test('shows the topic the view names', async () => {
    const s = stand();
    const root = s.panelElement();
    expect(topics(root)).toEqual(['overview', 'format', 'hotkeys']);
    root.querySelector<HTMLElement>('.helpTopic[data-topic="format"]')?.click();
    flushSync();
    expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'format' } });
    expect(text(root.querySelector('.helpContent'))).toContain('Choose a topic:');
    s.setPanel({ topic: 'format' });
    flushSync();
    expect(text(root.querySelector('.helpContent'))).toContain('italics');
    expect(root.querySelector('.helpTopic.active')?.getAttribute('data-topic')).toBe('format');
    s.setPanel({ topic: 'overview' });
    flushSync();
    [...root.querySelectorAll<HTMLAnchorElement>('.helpContent a')].find((a) => a.textContent === 'Hotkeys')?.click();
    flushSync();
    expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'hotkeys' } });
    s.dispose();
});

const groups = (root: Element) =>
    [...root.querySelectorAll('.hotkeyGroup')].map((group) => ({
        category: text(group.querySelector('.hotkeyGroupTitle')),
        hotkeys: [...group.querySelectorAll('.hotkeyItem')].map((item) => ({
            keys: [...item.querySelectorAll('.hotkeyKeys > span')].map((binding) =>
                [...binding.querySelectorAll('kbd')].map((kbd) => kbd.textContent),
            ),
            label: text(item.querySelector('.hotkeyLabel')),
        })),
    }));

test('lists visible hotkey commands by category', async () => {
    const s = stand();
    s.setPanel({ topic: 'hotkeys' });
    flushSync();
    const root = s.panelElement();
    expect(groups(root)).toEqual([
        {
            category: 'Chat',
            hotkeys: [
                { keys: [['↵']], label: 'Send message' },
                { keys: [['Ctrl', '↵']], label: 'Regenerate the last reply' },
                { keys: [['→'], ['Shift', '→']], label: 'Swipe right' },
            ],
        },
        { category: 'General', hotkeys: [{ keys: [['Ctrl', 'K']], label: 'Command palette' }] },
        { category: 'Help', hotkeys: [{ keys: [['Ctrl', 'F']], label: 'Search help' }] },
    ]);

    const stop = s.commands.register([
        { id: 'field.save', label: 'Save the field', category: 'Editing', keys: ['ctrl+s'], run },
    ]);
    flushSync();
    expect(groups(root).map((group) => group.category)).toEqual(['Chat', 'General', 'Help', 'Editing']);
    s.commands.keepBindingsIn({ load: () => ({}), save: () => undefined });
    s.commands.overrides.set({ 'palette.open': { keys: ['ctrl+p'] } });
    flushSync();
    expect(groups(root)[1]).toEqual({
        category: 'General',
        hotkeys: [{ keys: [['Ctrl', 'P']], label: 'Command palette' }],
    });
    stop();
    flushSync();
    expect(groups(root).map((group) => group.category)).toEqual(['Chat', 'General', 'Help']);
    s.dispose();
});

test('finds hotkeys by label, category and keys', async () => {
    const s = stand();
    const root = s.panelElement();
    const input = root.querySelector<HTMLInputElement>('.helpSearch') as HTMLInputElement;
    const labels = () => groups(root).flatMap((group) => group.hotkeys.map((hotkey) => hotkey.label));
    const count = () => text(root.querySelector('.helpTopic[data-topic="hotkeys"] .helpTopicCount'));

    type(input, 'regenerate');
    await flush();
    expect(labels()).toEqual(['Regenerate the last reply']);
    expect(count()).toBe('1');

    type(input, 'general');
    await flush();
    expect(labels()).toEqual(['Command palette']);

    type(input, 'ctrl+k');
    await flush();
    expect(labels()).toEqual(['Command palette']);

    type(input, 'delete the chat');
    await flush();
    expect(topics(root)).not.toContain('hotkeys');

    type(input, 'swipe');
    await flush();
    expect(count()).toBe('1');
    s.commands.register([{ id: 'chat.swipeLeft', label: 'Swipe left', category: 'Chat', keys: ['ArrowLeft'], run }]);
    flushSync();
    await flush();
    expect(labels()).toEqual(['Swipe right', 'Swipe left']);
    expect(count()).toBe('2');
    s.dispose();
});

test('filters cached topics locally while typing', async () => {
    const s = stand();
    const root = s.panelElement();
    const input = root.querySelector<HTMLInputElement>('.helpSearch') as HTMLInputElement;
    const sentBefore = s.sent.length;
    type(input, 'chat');
    await flush();
    expect(text(root.querySelector('.helpHeaderTitle'))).toBe('Search results');
    expect(topics(root)).toEqual(['hotkeys']);
    expect(text(root.querySelector('.helpTopic[data-topic="hotkeys"] .helpTopicCount'))).toBe('3');
    const section = (topic: string) => root.querySelector<HTMLElement>(`.helpSection[data-topic="${topic}"]`);
    expect(section('hotkeys')?.hidden).toBe(false);
    expect(section('format')?.hidden).toBe(true);
    expect(root.querySelector('.helpNoResults')).toBeNull();

    type(input, 'zzqqxxnomatchzz');
    await flush();
    expect(topics(root)).toEqual([]);
    expect(root.querySelector('.helpNoResults')).not.toBeNull();

    type(input, 'bold');
    await flush();
    root.querySelector<HTMLElement>('.helpTopic[data-topic="format"]')?.click();
    flushSync();
    expect(s.sent.length).toBe(sentBefore);

    type(input, '');
    expect(root.querySelector('.helpTopic.active')?.getAttribute('data-topic')).toBe('overview');
    s.dispose();
});

test('ends the search when a topic opens', async () => {
    const s = stand();
    const root = s.panelElement();
    const input = root.querySelector<HTMLInputElement>('.helpSearch') as HTMLInputElement;
    type(input, 'hotkeys');
    await flush();
    [...root.querySelectorAll<HTMLAnchorElement>('.helpContent a')].find((a) => a.textContent === 'Hotkeys')?.click();
    flushSync();
    expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'hotkeys' } });
    expect(input.value).toBe('');
    type(input, 'ctrl');
    s.setPanel({ topic: 'format' });
    flushSync();
    await flush();
    expect(input.value).toBe('');
    expect(text(root.querySelector('.helpHeaderTitle'))).not.toBe('Search results');
    s.dispose();
});
