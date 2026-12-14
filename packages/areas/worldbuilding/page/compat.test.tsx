import { createRoot, createSignal, flush as flushSync } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { TabProvider, UiProvider } from '@st/page/context';
import type { ActionResult, Client } from '@st/page/client';
import { testCommands } from '@st/page/focus-actions';
import { WORLD_VIEW, OVERVIEW_VIEW } from '../protocol.ts';
import { Worldbuilding } from './Worldbuilding.tsx';
import { worldbuildingCompat } from './compat.ts';
import type { OpenPage } from './compat.ts';
import { testTextPorts } from './text-ports.testing.ts';

const clientOf = (send: Client['send'], views: Record<string, unknown> = {}): Client => ({
    send,
    view: ((key: string) => () => views[key]) as Client['view'],
    write: () => {},
    flush: async () => true,
    sessionMoved: async () => {},
    reread: async () => {},
    version: (key) => (views[key] !== undefined ? 1 : 0),
});

const oldClient = clientOf(async () => ({ ok: true }));

// Draws the page in a tab of `tab`'s session, as the window's tabs do once the tab is in their list.
function drawTab(compat: ReturnType<typeof worldbuildingCompat>, tab: Client, active: () => boolean = () => true) {
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider value={{ client: oldClient, ...testCommands(), t: (text) => text }}>
                <TabProvider
                    value={{
                        id: 'tab',
                        session: () => 'page',
                        client: tab,
                        active,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <Worldbuilding
                        asked={compat.asked}
                        took={compat.took}
                        notify={() => {}}
                        activationSettings={() => null}
                        text={testTextPorts}
                    />
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    return {
        host,
        close() {
            dispose();
            host.remove();
        },
    };
}

test('a tab drawn before its open is answered shows what it was opened for, and only that', async () => {
    const sent: { type: string; payload: unknown }[] = [];
    const tab = clientOf(async (type, payload) => {
        sent.push({ type, payload });
        return { ok: true };
    });
    let answer = (_opened: { client: Client }) => {};
    const openPage: OpenPage = () =>
        new Promise((resolve) => {
            answer = resolve;
        });
    const shown = vi.fn();
    const compat = createRoot(() =>
        worldbuildingCompat(oldClient, openPage, { showTabs: shown, notify: () => {}, text: testTextPorts }),
    );
    const opening = compat.openCharacterBook('42');
    const drawn = drawTab(compat, tab);
    try {
        flushSync();
        expect(sent).toEqual([]);
        answer({ client: tab });
        await opening;
        flushSync();
        expect(sent.map(({ type }) => type)).toEqual(['worldbuilding.navigate']);
        expect(sent[0]?.payload).toMatchObject({ to: { kind: 'character', character: '42' } });
        expect(shown).toHaveBeenCalledOnce();
        expect(compat.asked(tab)).toBeNull();
    } finally {
        drawn.close();
    }
});

test('a tab nobody asked anything of shows the last world', () => {
    const sent: { type: string; payload: unknown }[] = [];
    const tab = clientOf(async (type, payload) => {
        sent.push({ type, payload });
        return { ok: true };
    });
    const compat = createRoot(() =>
        worldbuildingCompat(oldClient, async () => ({ client: tab }), {
            showTabs: () => {},
            notify: () => {},
            text: testTextPorts,
        }),
    );
    const drawn = drawTab(compat, tab);
    try {
        flushSync();
        expect(sent).toEqual([
            {
                type: 'worldbuilding.navigate',
                payload: expect.objectContaining({ to: expect.objectContaining({ kind: 'world', book: null }) }),
            },
        ]);
    } finally {
        drawn.close();
    }
});

test('an open the tabs refuse is told, and shows nothing', async () => {
    const notify = vi.fn();
    const showTabs = vi.fn();
    const compat = createRoot(() =>
        worldbuildingCompat(oldClient, async () => ({ error: 'No such page' }), {
            showTabs,
            notify,
            text: testTextPorts,
        }),
    );
    await compat.openWorld('Coast');
    expect(notify).toHaveBeenCalledWith('No such page');
    expect(showTabs).not.toHaveBeenCalled();
});

test('a hidden tab that resizes sends no viewport, and sends it once shown', async () => {
    const sent: string[] = [];
    const resizes: (() => void)[] = [];
    vi.stubGlobal(
        'ResizeObserver',
        class {
            constructor(callback: () => void) {
                resizes.push(callback);
            }
            observe() {}
            disconnect() {}
            unobserve() {}
        },
    );
    const views: Record<string, unknown> = {
        [WORLD_VIEW]: {
            id: '1',
            name: 'Old world',
            description: '',
            picture: null,
            cameWith: null,
            entries: 0,
            nameSuggestion: null,
            isGlobal: false,
            inCurrentChat: false,
        },
        [OVERVIEW_VIEW]: {
            book: '1',
            groupBy: null,
            entries: [],
            more: false,
            layout: { regionsByNestingLevel: [], cardTextCharacters: 0 },
        },
    };
    const tab = clientOf(async (type): Promise<ActionResult> => {
        sent.push(type);
        return { ok: true };
    }, views);
    const [active, setActive] = createSignal(true);
    const compat = createRoot(() =>
        worldbuildingCompat(oldClient, async () => ({ client: tab }), {
            showTabs: () => {},
            notify: () => {},
            text: testTextPorts,
        }),
    );
    const drawn = drawTab(compat, tab, active);
    try {
        flushSync();
        const pane = drawn.host.querySelector('.wb-pane')!;
        let paneWidth = 1000;
        Object.defineProperty(pane, 'clientWidth', { get: () => paneWidth });
        for (const resize of resizes) resize();
        flushSync();
        sent.length = 0;
        setActive(false);
        paneWidth = 0;
        for (const resize of resizes) resize();
        paneWidth = 600;
        for (const resize of resizes) resize();
        flushSync();
        expect(sent).toEqual([]);
        setActive(true);
        paneWidth = 1000;
        for (const resize of resizes) resize();
        flushSync();
        expect(sent).toEqual(['worldbuilding.setViewport']);
    } finally {
        drawn.close();
        vi.unstubAllGlobals();
    }
});
