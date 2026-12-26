import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { byRole, press, theOne, type } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { createCommands } from '@st/page/commands';
import { createFocusActions } from '@st/page/focus-actions';
import { createNotices } from '@st/page/notices';
import { TabProvider, UiProvider } from '@st/page/context';
import { textString } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { data } from '@st/protocol/test-data';
import { VIEW } from '../../protocol.ts';
import type { ListView } from '../../protocol.ts';
import { Launcher } from '../Launcher.tsx';

const LIST: ListView = {
    of: 'all',
    search: '',
    character: null,
    pinned: [],
    entries: [
        {
            id: 'a',
            chat: {
                history: '7',
                name: null,
                people: [{ id: '1', name: data('Ivy') }],
                picture: { images: [{ url: '/thumbnail/ivy', still: null }], collage: false },
            },
            message: { nodeId: 'n-a', text: data('here'), name: data('Ivy'), role: 'assistant', date: null },
            bookmarks: [],
            current: false,
            split: null,
            others: 0,
        },
    ],
    ends: {},
    more: false,
    bound: true,
    chatOpen: true,
};

test('Enter in the name of a line names it, and says so when it could not', async () => {
    const [view] = createSignal(LIST);
    const sent: { type: string; payload: unknown }[] = [];
    let answer: { ok: true } | { ok: false; error: string } = { ok: false, error: 'the disk is full' };
    const client: Client = {
        send: async (type, payload) => {
            if (!type.startsWith('chats.')) return { ok: true };
            sent.push({ type, payload });
            return answer;
        },
        view: <T,>(key: string) => (key === VIEW ? view : () => undefined) as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const t = (said: string | Text) => (typeof said === 'string' ? said : textString(said));
    const commands = createCommands();
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <UiProvider
                value={{
                    client,
                    commands,
                    focusActions: createFocusActions(commands, t),
                    notices: createNotices().notices,
                    t,
                }}
            >
                <TabProvider
                    value={{
                        id: 'new',
                        session: () => 's',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    {toElement(
                        viewOf(Launcher, {
                            old: { go: async () => null, animatedThumbnails: () => false },
                            lastPoint: async () => null,
                            start: async () => null,
                            importMessages: async () => null,
                            openPage: async () => null,
                            openHistory: () => {},
                        }),
                    )}
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    flush();
    const grid = theOne(host, 'treegrid', 'Recent');
    grid.focus();
    press(grid, 'ArrowRight');
    press(grid, 'ArrowRight');
    press(grid, 'Enter');
    const item = await vi.waitFor(() => theOne(document.body, 'menuitem', 'Rename'));
    press(item, 'Enter');
    const dialog = await vi.waitFor(() => theOne(document.body, 'dialog', 'Name this line'));
    const field = theOne(dialog, 'textbox', 'Name');
    type(field, 'The harbor');
    press(field, 'Enter');
    await vi.waitFor(() => expect(dialog.textContent).toContain('the disk is full'));
    answer = { ok: true };
    press(field, 'Enter');
    await vi.waitFor(() => expect(byRole(document.body, 'dialog')).toEqual([]));
    expect(sent.at(-1)).toEqual({
        type: 'chats.bookmark',
        payload: { history: '7', message: 'n-a', name: 'The harbor' },
    });
    dispose();
    host.remove();
});
