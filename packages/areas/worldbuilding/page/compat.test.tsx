import { flush as flushSync } from 'solid-js';
import { createRoot } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { ActionResult, Client } from '@st/page/client';
import { testCommands } from '@st/page/focus-actions';
import { WORLD_VIEW, OVERVIEW_VIEW } from '../protocol.ts';
import { Worldbuilding } from './Worldbuilding.tsx';
import { worldbuildingCompat } from './compat.ts';
import { testTextPorts } from './text-ports.testing.ts';

test.each([true, false])('loads embedded lore before revealing the drawer (success: %s)', async (ok) => {
    const sent: string[] = [];
    let request: unknown;
    const client: Client = {
        send: async (type, payload) => {
            request = payload;
            sent.push(type);
            return ok ? { ok: true } : { ok: false, error: 'Character book not found.' };
        },
        view: () => () => undefined,
        write: () => {},
        flush: async () => true,
        receive: () => {},
        reconnected: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const host = document.createElement('div');
    document.body.append(host);
    let dispose = () => {};
    let compat!: ReturnType<typeof worldbuildingCompat>;
    const stop = createRoot((cleanup) => {
        compat = worldbuildingCompat(client, {
            showPane: () => compat.setPaneVisible(true),
            notify: () => {},
            text: testTextPorts,
        });
        dispose = render(
            () => (
                <UiProvider value={{ client, ...testCommands(), t: (text) => text }}>
                    <Worldbuilding
                        visible={compat.visible()}
                        started={compat.started()}
                        target={compat.target()}
                        onTargetOpened={compat.targetOpened}
                        notify={() => {}}
                        activationSettings={() => null}
                        text={testTextPorts}
                    />
                </UiProvider>
            ),
            host,
        );
        return cleanup;
    });
    compat.openCharacterBook('42');
    flushSync();
    try {
        expect(sent).toEqual(['worldbuilding.navigate']);
        expect(request).toMatchObject({ to: { kind: 'character', character: '42' } });
        expect(compat.visible()).toBe(false);
        await vi.waitFor(() => expect(compat.target()).toBeNull());
        expect(compat.visible()).toBe(ok);
    } finally {
        dispose();
        stop();
        host.remove();
    }
});

test('does not reopen the old world when a reopened drawer resizes', async () => {
    const sent: string[] = [];
    const resizes: (() => void)[] = [];
    let finishOpening = () => {};
    const opened = new Promise<ActionResult>((resolve) => {
        finishOpening = () => resolve({ ok: true });
    });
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
    const client: Client = {
        send: (type) => {
            sent.push(type);
            return type === 'worldbuilding.navigate' ? opened : Promise.resolve({ ok: true });
        },
        view: ((key: string) => () => views[key]) as Client['view'],
        write: () => {},
        flush: async () => true,
        receive: () => {},
        reconnected: async () => {},
        reread: async () => {},
        version: (key) => (views[key] !== undefined ? 1 : 0),
    };
    const host = document.createElement('div');
    document.body.append(host);
    let dispose = () => {};
    let compat!: ReturnType<typeof worldbuildingCompat>;
    const stop = createRoot((cleanup) => {
        compat = worldbuildingCompat(client, {
            showPane: () => compat.setPaneVisible(true),
            notify: () => {},
            text: testTextPorts,
        });
        dispose = render(
            () => (
                <UiProvider value={{ client, ...testCommands(), t: (text) => text }}>
                    <Worldbuilding
                        visible={compat.visible()}
                        started={compat.started()}
                        target={compat.target()}
                        onTargetOpened={compat.targetOpened}
                        notify={() => {}}
                        activationSettings={() => null}
                        text={testTextPorts}
                    />
                </UiProvider>
            ),
            host,
        );
        return cleanup;
    });
    try {
        compat.setPaneVisible(true);
        flushSync();
        const pane = host.querySelector('.wb-pane')!;
        let paneWidth = 1000;
        Object.defineProperty(pane, 'clientWidth', { get: () => paneWidth });
        for (const resize of resizes) resize();
        compat.setPaneVisible(false);
        flushSync();
        paneWidth = 0;
        for (const resize of resizes) resize();
        sent.length = 0;
        compat.openCharacterBook('42');
        flushSync();
        paneWidth = 600;
        for (const resize of resizes) resize();
        expect(resizes.length).toBeGreaterThan(0);
        expect(sent).toEqual(['worldbuilding.navigate']);
        expect(compat.visible()).toBe(false);
        finishOpening();
        await opened;
        await vi.waitFor(() => expect(compat.visible()).toBe(true));
        paneWidth = 1000;
        for (const resize of resizes) resize();
        flushSync();
        expect(sent).toEqual(['worldbuilding.navigate', 'worldbuilding.setViewport']);
    } finally {
        dispose();
        stop();
        host.remove();
        vi.unstubAllGlobals();
    }
});
