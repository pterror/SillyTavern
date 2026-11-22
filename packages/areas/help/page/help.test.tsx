import { flush as flushSync } from 'solid-js';
import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import { PANEL_VIEW } from '../protocol.ts';
import type { PanelView } from '../protocol.ts';
import type { Client } from '@st/page/client';
import { UiProvider } from '@st/page/context';
import { createCommands } from '@st/page/commands';
import { createFocusActions } from '@st/page/focus-actions';
import type { Command } from '@st/page/commands';
import { Help } from './Help.tsx';
import type { Browser, OldPage } from './Help.tsx';
import type { HelpEntry } from './Entries.tsx';
import { helpCompat } from './compat.ts';

const COMMANDS: Record<Browser, string[]> = { slash: ['echo', 'help', 'run'], macros: ['user', 'char'] };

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

function stand(first: PanelView = { open: false }, browsersLoaded: Promise<void> = Promise.resolve()) {
    const [panel, setPanel] = createSignal<PanelView>(first);
    const commands = createCommands();
    commands.register(REGISTERED);
    flushSync();
    const sent: { type: string; payload: unknown }[] = [];
    const requestedViews: string[] = [];
    let held = false;
    let waiting: (() => void)[] = [];
    const client: Client = {
        send: async (type, payload) => {
            sent.push({ type, payload });
            if (held) await new Promise<void>((resolve) => waiting.push(resolve));
            if (type === 'help.open') setPanel({ open: true, topic: 'overview' });
            if (type === 'help.close') setPanel({ open: false });
            return { ok: true };
        },
        view: <T,>(key: string) => {
            requestedViews.push(key);
            return (key === PANEL_VIEW ? panel : () => undefined) as () => T | undefined;
        },
        receive: () => {},
        reconnected: async () => {},
        reread: async () => {},
        version: () => 1,
    };
    const layers: { content: HTMLElement; requestClose: () => void; raised: number; closed: boolean }[] = [];
    const old: OldPage = {
        layer(content) {
            const layer = {
                content,
                requestClose: () => content.querySelector<HTMLButtonElement>('.editorLayerClose')?.click(),
                raised: 1,
                closed: false,
            };
            document.body.append(content);
            layers.push(layer);
            return {
                raise: () => void layer.raised++,
                close: () => {
                    layer.closed = true;
                    content.remove();
                },
            };
        },
        async entries(kind) {
            await browsersLoaded;
            return COMMANDS[kind].map(
                (id) =>
                    ({
                        id,
                        signature: id,
                        description: '',
                        html: null,
                        category: '',
                        order: 0,
                        aliasOf: null,
                        rawQuotes: false,
                        aliases: [],
                        args: [],
                        returns: '',
                        examples: [],
                    }) satisfies HelpEntry,
            );
        },
    };
    const compat = helpCompat(client);
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider
                value={{
                    client,
                    commands,
                    focusActions: createFocusActions(createCommands(), (text) => text),
                    t: (text) => text,
                }}
            >
                <Help
                    visible={compat.visible()}
                    old={old}
                    onRaise={(raise) => compat.onRaise(raise)}
                    onClose={() => compat.close()}
                />
            </UiProvider>
        ),
        host,
    );
    const panelElement = () => document.querySelector<HTMLElement>('.helpLayer');
    const hold = () => {
        held = true;
    };
    const letGo = () => {
        held = false;
        const go = waiting;
        waiting = [];
        for (const resolve of go) resolve();
    };
    return {
        compat,
        commands,
        setPanel,
        sent,
        requestedViews,
        layers,
        panelElement,
        hold,
        letGo,
        dispose: () => {
            dispose();
            host.remove();
            for (const layer of layers) layer.content.remove();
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

test('ignores a late catalogue response after Help closes', async () => {
    let release: (() => void) | undefined;
    const loading = new Promise<void>((resolve) => {
        release = resolve;
    });
    const s = stand({ open: false }, loading);
    await s.compat.open('');
    s.setPanel({ open: true, topic: 'slash' });
    flushSync();
    expect(s.commands.all().some((command) => command.id === 'help.search')).toBe(true);
    s.compat.close();
    flushSync();
    release!();
    await flush();
    expect(s.panelElement()).toBeNull();
    expect(s.commands.all().some((command) => command.id === 'help.search')).toBe(false);
    expect(s.layers).toHaveLength(1);
    s.dispose();
});

const text = (element: Element | null | undefined) => element?.textContent ?? '';
const topics = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('.helpTopic')].map((item) => item.dataset['topic']);

test('fetches and renders nothing until help opens', async () => {
    const { compat, sent, requestedViews, layers, panelElement, dispose } = stand();
    expect(panelElement()).toBeNull();
    expect(requestedViews).toEqual([]);
    expect(await compat.open('')).toBeNull();
    expect(requestedViews).toContain(PANEL_VIEW);
    expect(sent).toEqual([{ type: 'help.open', payload: { name: '' } }]);
    const root = panelElement();
    expect(root).not.toBeNull();
    expect(root?.querySelector('.helpTopic.active')?.getAttribute('data-topic')).toBe('overview');
    expect(text(root?.querySelector('.helpHeaderTitle'))).toBe('Overview');
    expect(layers).toHaveLength(1);
    const raisedBefore = layers[0]?.raised ?? 0;
    await compat.open('slash');
    expect(layers).toHaveLength(1);
    expect(layers[0]?.raised).toBeGreaterThan(raisedBefore);
    dispose();
});

test('shows the topic the view names', async () => {
    const s = stand();
    await s.compat.open('');
    const root = s.panelElement() as HTMLElement;
    expect(topics(root)).toEqual(['overview', 'slash', 'format', 'hotkeys', 'macros']);
    root.querySelector<HTMLElement>('.helpTopic[data-topic="format"]')?.click();
    flushSync();
    expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'format' } });
    expect(text(root.querySelector('.helpContent'))).toContain('Choose a topic:');
    s.setPanel({ open: true, topic: 'format' });
    flushSync();
    expect(text(root.querySelector('.helpContent'))).toContain('italics');
    expect(root.querySelector('.helpTopic.active')?.getAttribute('data-topic')).toBe('format');
    s.setPanel({ open: true, topic: 'overview' });
    flushSync();
    [...root.querySelectorAll<HTMLAnchorElement>('.helpContent a')].find((a) => a.textContent === 'Hotkeys')?.click();
    flushSync();
    expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'hotkeys' } });
    s.setPanel({ open: true, topic: 'slash' });
    flushSync();
    await flush();
    expect(root.querySelector('.helpSection[data-topic="slash"] .slashCommandBrowser')).not.toBeNull();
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
    await s.compat.open('hotkeys');
    s.setPanel({ open: true, topic: 'hotkeys' });
    flushSync();
    const root = s.panelElement() as HTMLElement;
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
    await s.compat.open('');
    const root = s.panelElement() as HTMLElement;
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
    await s.compat.open('');
    const root = s.panelElement() as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('.helpSearch') as HTMLInputElement;
    const sentBefore = s.sent.length;
    type(input, 'chat');
    await flush();
    expect(text(root.querySelector('.helpHeaderTitle'))).toBe('Search results');
    expect(topics(root)).toEqual(['hotkeys']);
    expect(text(root.querySelector('.helpTopic[data-topic="hotkeys"] .helpTopicCount'))).toBe('3');
    const section = (topic: string) => root.querySelector<HTMLElement>(`.helpSection[data-topic="${topic}"]`);
    expect(section('hotkeys')?.hidden).toBe(false);
    expect(section('macros')?.hidden).toBe(true);
    expect(section('format')?.hidden).toBe(true);
    expect(root.querySelector('.helpNoResults')).toBeNull();

    type(input, 'e');
    await flush();
    expect(topics(root)).toContain('slash');
    expect(text(root.querySelector('.helpTopic[data-topic="slash"] .helpTopicCount'))).toBe('2');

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
    await s.compat.open('');
    const root = s.panelElement() as HTMLElement;
    const input = root.querySelector<HTMLInputElement>('.helpSearch') as HTMLInputElement;
    type(input, 'hotkeys');
    await flush();
    [...root.querySelectorAll<HTMLAnchorElement>('.helpContent a')].find((a) => a.textContent === 'Hotkeys')?.click();
    flushSync();
    expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'hotkeys' } });
    expect(input.value).toBe('');
    type(input, 'ctrl');
    s.setPanel({ open: true, topic: 'slash' });
    flushSync();
    await flush();
    expect(input.value).toBe('');
    expect(text(root.querySelector('.helpHeaderTitle'))).not.toBe('Search results');
    s.dispose();
});

test('keeps the side menu topics while counting', async () => {
    let load = () => {};
    const loaded = new Promise<void>((resolve) => (load = resolve));
    const s = stand({ open: false }, loaded);
    await s.compat.open('');
    const root = s.panelElement() as HTMLElement;
    type(root.querySelector<HTMLInputElement>('.helpSearch') as HTMLInputElement, 'chat');
    await flush();
    expect(topics(root)).toEqual(['overview', 'slash', 'format', 'hotkeys', 'macros']);
    expect(root.querySelector('.helpTopic.active')?.getAttribute('data-topic')).toBe('overview');
    expect(root.querySelector('.helpNoResults')).toBeNull();
    load();
    await flush();
    expect(topics(root)).toEqual(['hotkeys']);
    s.dispose();
});

test('closes at once and tells the server afterwards', async () => {
    const s = stand();
    await s.compat.open('');
    const layer = s.layers[0];
    s.hold();
    flushSync();
    layer?.requestClose();
    flushSync();
    expect(layer?.closed).toBe(true);
    expect(s.panelElement()).toBeNull();
    expect(s.sent.at(-1)).toEqual({ type: 'help.close', payload: {} });
    s.setPanel({ open: true, topic: 'slash' });
    flushSync();
    await flush();
    expect(s.panelElement()).toBeNull();
    s.letGo();
    flushSync();
    await flush();
    expect(s.panelElement()).toBeNull();
    expect(await s.compat.open('')).toBeNull();
    expect(s.panelElement()).not.toBeNull();
    expect(s.layers).toHaveLength(2);
    s.dispose();
});

test('closes when the server reports help closed', async () => {
    const s = stand();
    await s.compat.open('');
    s.setPanel({ open: false });
    flushSync();
    expect(s.layers[0]?.closed).toBe(true);
    expect(s.sent.filter((sent) => sent.type === 'help.close')).toHaveLength(0);
    s.dispose();
});
