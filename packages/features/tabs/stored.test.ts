import { expect, test } from 'vite-plus/test';
import { fromFlat, fromRegions } from './stored.ts';
import type { RegionsForm } from './stored.ts';
import type { LayoutTab } from './layout.ts';

const page = (id: string) => ({ id, kind: 'page' as const, session: `s-${id}`, page: 'help', target: null });
const group = (id: string, ...tabs: string[]) => ({
    type: 'group' as const,
    id,
    tabs: tabs.map(page),
    active: tabs[0] ?? null,
});

const regions = (patch: Partial<RegionsForm>): RegionsForm => ({
    areas: { main: group('m', 'a'), left: null, right: null, bottom: null },
    shown: { left: false, right: false, bottom: false },
    size: { left: 320, right: 320, bottom: 320 },
    focus: 'm',
    lastChat: null,
    recent: ['a'],
    ...patch,
});

test('regions become one layout tab: sides in columns of their own, bottom under main, hidden ones collapsed', () => {
    const window = fromRegions(
        regions({
            areas: {
                main: {
                    type: 'split',
                    dir: 'row',
                    sizes: [0.25, 0.75],
                    children: [group('m', 'a'), group('m2', 'b')],
                },
                left: group('l', 'c'),
                right: null,
                bottom: group('b', 'd'),
            },
            shown: { left: false, right: false, bottom: true },
            size: { left: 480, right: 320, bottom: 180 },
            focus: 'l',
            lastChat: 'gone',
            recent: ['c', 'x', 'a'],
        }),
        'Layout',
    );
    expect(window.root.tabs.map((tab) => tab.kind)).toEqual(['layout']);
    const layout = window.root.tabs[0] as LayoutTab;
    expect(window.root.active).toBe(layout.id);
    expect(layout.grid.cols).toEqual([0.3, 0.7]);
    expect(layout.grid.rows).toEqual([0.8, 0.2]);
    expect(layout.grid.cells).toEqual([
        {
            row: 0,
            col: 1,
            rowSpan: 1,
            colSpan: 1,
            node: {
                type: 'grid',
                rows: [1],
                cols: [0.25, 0.75],
                cells: [
                    { row: 0, col: 0, rowSpan: 1, colSpan: 1, node: group('m', 'a') },
                    { row: 0, col: 1, rowSpan: 1, colSpan: 1, node: group('m2', 'b') },
                ],
            },
        },
        { row: 0, col: 0, rowSpan: 2, colSpan: 1, node: { ...group('l', 'c'), collapsed: true } },
        { row: 1, col: 1, rowSpan: 1, colSpan: 1, node: group('b', 'd') },
    ]);
    // The focused group was hidden, so the first shown group takes focus.
    expect(window.focus).toBe('m');
    expect(layout.focus).toBe('m');
    expect(window.lastChat).toBeNull();
    expect(window.recent).toEqual(['c', 'a']);
});

test('main alone becomes the layout tab grid; its empty group stays', () => {
    const one = fromRegions(regions({ areas: { main: group('m'), left: null, right: null, bottom: null } }), 'L');
    expect((one.root.tabs[0] as LayoutTab).grid).toEqual({
        type: 'grid',
        rows: [1],
        cols: [1],
        cells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 1, node: { type: 'group', id: 'm', tabs: [], active: null } }],
    });
    const split = fromRegions(
        regions({
            areas: {
                main: { type: 'split', dir: 'column', sizes: [0.5, 0.5], children: [group('m', 'a'), group('n', 'b')] },
                left: null,
                right: null,
                bottom: null,
            },
            focus: 'n',
        }),
        'L',
    );
    expect((split.root.tabs[0] as LayoutTab).grid.rows).toEqual([0.5, 0.5]);
    expect(split.focus).toBe('n');
});

test('a flat strip becomes one group in one layout tab', () => {
    const window = fromFlat({ tabs: [page('a'), page('b')], active: 'b', lastChat: null }, 'Layout');
    const layout = window.root.tabs[0] as LayoutTab;
    expect(layout.grid.cells).toEqual([
        { row: 0, col: 0, rowSpan: 1, colSpan: 1, node: { ...group('group', 'a', 'b'), active: 'b' } },
    ]);
    expect(window.focus).toBe('group');
    expect(window.recent).toEqual(['b']);
});
