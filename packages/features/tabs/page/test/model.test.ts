import { expect, test, vi } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { holdClosing } from '@st/page/closing';
import type { GridView, GroupView, ListView, Tab } from '../../protocol.ts';
import { tabsModel, topEndGroup } from '../model.ts';

const tab = (id: string, session: string): Tab => ({
    id,
    kind: 'page',
    session,
    title: null,
    subject: null,
    subjectKey: null,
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
        canReopen: false,
    };
    const send = vi.fn(async () => ({ ok: true as const, at: null }));
    const client = { view: () => () => list, send } as unknown as Client;
    const model = tabsModel({
        client,
        old: { failed: () => {}, shown: () => {} },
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

test('the group in the top right corner is the rightmost of the top row that is drawn, inside nested grids too', () => {
    const group = (id: string, collapsed = false): GroupView => ({
        type: 'group',
        id,
        tabs: [],
        active: null,
        collapsed,
    });
    const cell = (row: number, col: number, node: GroupView | GridView) => ({ row, col, rowSpan: 1, colSpan: 1, node });
    const grid = (cells: GridView['cells']): GridView => ({ type: 'grid', rows: [0.5, 0.5], cols: [0.5, 0.5], cells });
    const inner = grid([cell(1, 0, group('low')), cell(0, 0, group('upper'))]);
    expect(topEndGroup(grid([cell(0, 0, group('left')), cell(1, 1, group('below')), cell(0, 1, inner)]))?.id).toBe(
        'upper',
    );
    expect(topEndGroup(grid([cell(0, 0, group('left')), cell(0, 1, group('right', true))]))?.id).toBe('left');
    expect(topEndGroup(grid([cell(0, 0, group('only', true))]))).toBeNull();
});
