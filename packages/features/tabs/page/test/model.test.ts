import { expect, test, vi } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { holdClosing } from '@st/page/closing';
import type { ListView, Tab } from '../../protocol.ts';
import { tabsModel } from '../model.ts';

const tab = (id: string, session: string): Tab => ({
    id,
    kind: 'page',
    session,
    title: null,
    subject: null,
    status: 'idle',
    page: 'character',
    actsOn: null,
    target: null,
    pinned: false,
    preview: false,
    group: 'root',
    layout: null,
});

test("a tab closes only once what holds its session's closing settles", async () => {
    const shown = tab('t1', 's1');
    const list: ListView = {
        tabs: [shown],
        root: { id: 'root', tabs: ['t1'], active: 't1' } as unknown as ListView['root'],
        focus: 'root',
        active: 't1',
        lastChat: null,
    };
    const send = vi.fn(async () => ({ ok: true as const, at: null }));
    const client = { view: () => () => list, send } as unknown as Client;
    const model = tabsModel({
        client,
        old: { mayClose: () => true, failed: () => {}, shown: () => {} },
        pages: {},
        t: (said) => said,
    });
    let write = () => {};
    holdClosing('s1', new Promise<void>((done) => (write = done)));
    model.close(shown);
    await new Promise((done) => setTimeout(done, 10));
    expect(send).not.toHaveBeenCalled();
    write();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('tabs.close', { id: 't1' }));
});
