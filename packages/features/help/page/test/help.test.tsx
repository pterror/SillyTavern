import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, nameOf, press, theOne, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { createCommands } from '@st/page/commands';
import type { Command } from '@st/page/commands';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { createFocusActions } from '@st/page/focus-actions';
import { createNotices } from '@st/page/notices';
import { PANEL_VIEW } from '../../protocol.ts';
import type { PanelView } from '../../protocol.ts';
import { Help } from '../Help.tsx';

const run = () => undefined;

const REGISTERED: Command[] = [
    { id: 'chat.send', label: 'Send message', category: 'Chat', keys: ['Enter'], run },
    { id: 'palette.open', label: 'Command palette', category: 'General', keys: ['ctrl+k'], run },
    { id: 'chat.regenerate', label: 'Regenerate the last reply', category: 'Chat', keys: ['ctrl+Enter'], run },
    { id: 'chat.unbound', label: 'Delete the chat', category: 'Chat', run },
    { id: 'chat.swipe', label: 'Swipe right', category: 'Chat', keys: ['ArrowRight', 'shift+ArrowRight'], run },
    { id: 'tabs.keep', label: 'Stay on the tab', category: 'Editing', keys: ['ArrowLeft'], hidden: true, run },
];

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

// Renders Help in a tab whose session view is `panel`.
function stand() {
    const [panel, setPanel] = createSignal<PanelView>({ topic: 'overview' });
    const [active, setActive] = createSignal(true);
    const commands = createCommands();
    commands.register(REGISTERED);
    const sent: { type: string; payload: unknown }[] = [];
    const client: Client = {
        send: async (kind, payload) => {
            sent.push({ type: kind, payload });
            return { ok: true };
        },
        view: <T,>(key: string) => (key === PANEL_VIEW ? panel : () => undefined) as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 1,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <UiProvider
                    value={{
                        client,
                        commands,
                        focusActions: createFocusActions(createCommands(), (words) => words),
                        notices: createNotices().notices,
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
                        {toElement(viewOf(Help, {}))}
                    </TabProvider>
                </UiProvider>
            </KitProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const topics = () => theOne(host, 'listbox', 'Help topics');
    return {
        host,
        commands,
        setPanel: (next: PanelView) => {
            setPanel(next);
            flush();
        },
        setActive,
        sent,
        search: () => host.querySelector<HTMLInputElement>('input[type=search]')!,
        // Each option's title: its text but the count after it.
        topics: () =>
            byRole(topics(), 'option').map((option) =>
                option.textContent.slice(
                    0,
                    option.textContent.length - (option.querySelector('[data-part=meta]')?.textContent.length ?? 0),
                ),
            ),
        counts: () => byRole(topics(), 'option').map((option) => option.querySelector('[data-part=meta]')?.textContent),
        selected: () => byRole(topics(), 'option').find((option) => option.getAttribute('aria-selected') === 'true'),
        headings: () => [...host.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((heading) => heading.textContent),
        // Each category's hotkeys, as the list shows them: each label and its bindings' keys.
        groups: () =>
            [...host.querySelectorAll('[data-kit=section]')]
                .filter((section) => section.querySelector(':scope > [data-part=body] > [data-kit=facts]') !== null)
                .map((section) => ({
                    category: section.querySelector('[data-part=title]')?.textContent,
                    hotkeys: [...section.querySelectorAll('dt')].map((term) => ({
                        label: term.textContent,
                        keys: [...(term.nextElementSibling?.querySelectorAll('[data-part=binding]') ?? [])].map(
                            (binding) => [...binding.querySelectorAll('kbd')].map((key) => key.textContent),
                        ),
                    })),
                })),
    };
}

const searching = async (s: ReturnType<typeof stand>, query: string) => {
    type(s.search(), query);
    await vi.waitFor(() => expect(s.search().value).toBe(query));
};

test('focuses the search on Ctrl+F only while its tab is the active one', () => {
    const s = stand();
    expect(nameOf(s.search())).toBe('Search all help');
    s.setActive(false);
    flush();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
    expect(document.activeElement).not.toBe(s.search());
    s.setActive(true);
    flush();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
    expect(document.activeElement).toBe(s.search());
});

test('shows the topic the view names, and a choice in the list opens another', async () => {
    const s = stand();
    expect(s.topics()).toEqual(['Overview', 'Formatting', 'Hotkeys']);
    expect(s.selected()?.textContent).toBe('Overview');
    expect(s.host.textContent).toContain('Choose a topic:');
    press(theOne(s.host, 'button', 'Formatting'), 'Enter');
    await vi.waitFor(() => expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'format' } }));
    s.setPanel({ topic: 'format' });
    expect(s.host.textContent).toContain('Text formatting commands:');
    await vi.waitFor(() => expect(s.selected()?.textContent).toBe('Formatting'));
    const list = theOne(s.host, 'listbox', 'Help topics');
    press(list, 'End');
    press(list, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'hotkeys' } }));
});

test('draws each formatting sample from its markdown, its word escaped', () => {
    const s = stand();
    s.setPanel({ topic: 'format' });
    const samples = [...s.host.querySelectorAll('[data-kit=user-text]')].map((sample) => sample.textContent);
    expect(samples).toContain('*italics*');
    expect(samples).toContain('```\nlike this\n```');
    expect(samples).toContain('[hyperlink](https://docs.sillytavern.app/)');
    expect([...s.host.querySelectorAll('code')].map((code) => code.textContent)).toContain('```text```');
});

test('lists bound, listed commands by category as the registry changes', () => {
    const s = stand();
    s.setPanel({ topic: 'hotkeys' });
    expect(s.groups()).toEqual([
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
    flush();
    expect(s.groups().map((group) => group.category)).toEqual(['Chat', 'General', 'Help', 'Editing']);
    s.commands.keepBindingsIn({ load: () => ({}), save: () => undefined });
    s.commands.overrides.set({ 'palette.open': { keys: ['ctrl+p'] } });
    flush();
    expect(s.groups()[1]).toEqual({
        category: 'General',
        hotkeys: [{ keys: [['Ctrl', 'P']], label: 'Command palette' }],
    });
    stop();
    flush();
    expect(s.groups().map((group) => group.category)).toEqual(['Chat', 'General', 'Help']);
});

test('finds hotkeys by label, category and keys, counting them per topic', async () => {
    const s = stand();
    const labels = () => s.groups().flatMap((group) => group.hotkeys.map((hotkey) => hotkey.label));
    await searching(s, 'regenerate');
    expect(labels()).toEqual(['Regenerate the last reply']);
    expect(s.counts()).toEqual(['1']);
    await searching(s, 'general');
    expect(labels()).toEqual(['Command palette']);
    await searching(s, 'ctrl+k');
    expect(labels()).toEqual(['Command palette']);
    await searching(s, 'delete the chat');
    expect(s.topics()).not.toContain('Hotkeys');
    await searching(s, 'swipe');
    expect(s.counts()).toEqual(['1']);
    s.commands.register([{ id: 'chat.swipeLeft', label: 'Swipe left', category: 'Chat', keys: ['ArrowLeft'], run }]);
    flush();
    expect(labels()).toEqual(['Swipe right', 'Swipe left']);
    expect(s.counts()).toEqual(['2']);
});

test('searches the loaded topics locally; a choice while searching goes to its results', async () => {
    const s = stand();
    const before = s.sent.length;
    await searching(s, 'chat');
    expect(s.headings()[0]).toBe('Search results');
    expect(s.topics()).toEqual(['Hotkeys']);
    expect(s.counts()).toEqual(['3']);
    expect(s.host.textContent).not.toContain('No results.');
    await searching(s, 'zzqqxxnomatchzz');
    expect(s.topics()).toEqual([]);
    expect(s.host.textContent).toContain('No results.');
    await searching(s, 'bold');
    expect(s.topics()).toEqual(['Formatting']);
    const list = theOne(s.host, 'listbox', 'Help topics');
    press(list, 'Home');
    press(list, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Formatting'));
    expect(s.sent.length).toBe(before);
    await searching(s, '');
    await vi.waitFor(() => expect(s.selected()?.textContent).toBe('Overview'));
});

test('ends the search when a topic opens', async () => {
    const s = stand();
    await searching(s, 'hotkeys');
    press(theOne(s.host, 'button', 'Hotkeys'), 'Enter');
    await vi.waitFor(() => expect(s.sent.at(-1)).toEqual({ type: 'help.setTopic', payload: { topic: 'hotkeys' } }));
    await vi.waitFor(() => expect(s.search().value).toBe(''));
    await searching(s, 'ctrl');
    s.setPanel({ topic: 'format' });
    await vi.waitFor(() => expect(s.search().value).toBe(''));
    expect(s.headings()[0]).not.toBe('Search results');
});
