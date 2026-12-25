import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { KitProvider, anchorOf, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import { byRole, press } from '@st/kit/testing';
import type { AppClient } from '@st/page/app';
import { data } from '@st/protocol/test-data';
import type { PanelView } from '../../protocol.ts';
import { Activations } from '../Activations.tsx';
import type { OpenedPanel } from '../Activations.tsx';

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const PANEL: PanelView = {
    message: 'm2',
    entries: [
        {
            label: { thing: 'entry:lantern', text: data('The lantern'), labelKind: 'name' },
            world: { thing: null, text: data('Hall') },
            start: '0',
            open: { book: 'Hall', entry: 'lantern' },
            reason: 'key',
            keys: [{ key: data('lantern'), where: [{ message: 'm1', spans: [[0, 7]] }, { field: 'scenario' }] }],
            via: [],
        },
        {
            label: { thing: null, text: data('Door') },
            world: { thing: null, text: data('Hall') },
            start: '0',
            open: null,
            reason: 'always',
            keys: [],
            via: [0],
        },
    ],
    cut: [
        {
            label: { thing: null, text: data('Cellar') },
            world: { thing: null, text: data('Hall') },
            start: '0',
            open: null,
            reason: 'budget',
        },
    ],
    nameStyles: {} as PanelView['nameStyles'],
};

function mount() {
    const [panel, setPanel] = createSignal<PanelView | undefined>(undefined);
    const sent: unknown[][] = [];
    const client: AppClient = {
        send: (type, payload) => {
            sent.push([type, payload]);
            return Promise.resolve({ ok: true });
        },
        view: <T,>() => panel as () => T | undefined,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
    };
    const [opened, setOpened] = createSignal<OpenedPanel | null>(null);
    const old = { messageNumber: (id: string) => (id === 'm1' ? 1 : null), openEntryAt: vi.fn() };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                {toElement(
                    viewOf(Activations, {
                        client,
                        get openedPanel() {
                            return opened();
                        },
                        old,
                        onClose: () => setOpened(null),
                    }),
                )}
            </KitProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent, old, setPanel, setOpened };
}

const region = () => byRole(document.body, 'region', 'Worldbuilding entries used for this reply')[0];

test('opens against its anchor, asks for the reply, and closes the view as it goes', () => {
    const { sent, setOpened } = mount();
    const anchor = document.createElement('button');
    document.body.append(anchor);
    cleanups.push(() => anchor.remove());
    setOpened({ message: 'm2', anchor: anchorOf(anchor) });
    flush();
    expect(region()).toBeDefined();
    expect(sent).toEqual([['activations.open', { message: 'm2' }]]);
    expect(region()!.textContent).toContain('Loading…');
    setOpened(null);
    flush();
    expect(region()).toBeUndefined();
    expect(sent.at(-1)).toEqual(['activations.close', {}]);
});

test('words why each entry was used, and why the rest were left out', () => {
    const { setPanel, setOpened } = mount();
    setOpened({ message: 'm2' });
    setPanel(PANEL);
    flush();
    const shown = region()!.textContent;
    expect(shown).toContain('“lantern” in message #1, the scenario');
    expect(shown).toContain('Constant');
    expect(shown).toContain('Via The lantern');
    expect(byRole(region()!, 'heading', 'Left out')).toHaveLength(1);
    expect(shown).toContain('Budget full');
});

test('an entry it can open is a button that opens it and closes the panel', () => {
    const { old, setPanel, setOpened } = mount();
    setOpened({ message: 'm2' });
    setPanel(PANEL);
    flush();
    const [lantern] = byRole(region()!, 'button', 'The lantern');
    expect(byRole(region()!, 'button', 'Door')).toHaveLength(0);
    press(lantern!, 'Enter');
    flush();
    expect(old.openEntryAt).toHaveBeenCalledWith('Hall', 'lantern');
    expect(region()).toBeUndefined();
});

test('a panel for another reply is not shown', () => {
    const { setPanel, setOpened } = mount();
    setOpened({ message: 'm3' });
    setPanel(PANEL);
    flush();
    expect(region()!.textContent).toContain('Loading…');
});
