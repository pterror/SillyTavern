import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { toElement, viewOf } from '@st/kit/host';
import { nameOf, press } from '@st/kit/testing';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { ListView, Tab } from '../../protocol.ts';
import { ChatTarget } from '../ChatTarget.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const tab = (id: string, over: Partial<Tab>): Tab => ({
    id,
    kind: 'chat',
    session: id,
    title: null,
    subject: null,
    status: 'idle',
    page: null,
    actsOn: null,
    target: null,
    pinned: false,
    preview: false,
    group: 'g',
    layout: null,
    ...over,
});

function mount(answer: { ok: true } | { ok: false; error: string } = { ok: true }) {
    const list = {
        tabs: [
            tab('c1', {
                title: {
                    history: '7',
                    name: null,
                    people: [
                        { id: '1', name: data('Alice') },
                        { id: '2', name: data('Bob') },
                    ],
                    picture: { images: [], collage: false },
                },
            }),
            tab('c2', {}),
            tab('settings', { kind: 'page', page: 'settings-response', session: 's' }),
        ],
        lastChat: 'c1',
    } as unknown as ListView;
    const sent: { type: string; payload: unknown }[] = [];
    const home = {
        send: async (type: string, payload: unknown) => {
            sent.push({ type, payload });
            return answer;
        },
        view: () => () => list,
    } as unknown as Client;
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <TabProvider
                value={{
                    id: 'settings',
                    session: () => 's',
                    client: home,
                    active: () => true,
                    openPage: async () => ({ error: 'no tabs' }),
                }}
            >
                {toElement(viewOf(ChatTarget, { home }))}
            </TabProvider>
        ),
        host,
    );
    flush();
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return { host, sent };
}

test('offers the last chat tab or a chosen one, and sends the choice', async () => {
    const { host, sent } = mount();
    const picker = host.querySelector('[role=combobox]')!;
    expect(nameOf(picker)).toBe('For the tab');
    press(picker, 'ArrowDown');
    await vi.waitFor(() =>
        expect([...host.querySelectorAll('[role=option]')].map((option) => option.textContent)).toEqual([
            'The tab used last (Alice, Bob)',
            'Alice, Bob',
            'New tab',
        ]),
    );
    press(picker, 'ArrowDown');
    press(picker, 'ArrowDown');
    press(picker, 'Enter');
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'tabs.target', payload: { id: 'settings', target: 'c2' } }]));
});
