import { allGroups, groupsOf, newGroup, singleGrid } from './layout.ts';
import type { ContentTab, Grid, Group, LayoutTab, Stored, StoredTab } from './layout.ts';

// Window forms kept by earlier versions, by the field of the window entity that holds them (`src/windows.js`).
type Side = 'left' | 'right' | 'bottom';
type RegionNode =
    | { type: 'group'; id: string; tabs: ContentTab[]; active: string | null }
    | { type: 'split'; dir: 'row' | 'column'; children: RegionNode[]; sizes: number[] };
// `areas` (Dec 15 to Dec 20 2026): four regions, each a tree of groups and splits. `size`: side region width (bottom:
// height) in CSS pixels.
export type RegionsForm = {
    areas: Record<'main', RegionNode> & Record<Side, RegionNode | null>;
    shown: Record<Side, boolean>;
    size: Record<Side, number>;
    focus: string;
    lastChat: string | null;
    recent: string[];
};
// `layout` (before Dec 15 2026): one strip.
export type FlatForm = { tabs: ContentTab[]; active: string | null; lastChat: string | null };

// Viewport that side region pixel sizes become track shares of; a common desktop size.
const REFERENCE = { width: 1600, height: 900 };
const LEAST_SHARE = 0.05;

// Ids of what conversion adds; unique within a window, whose own ids are UUIDs.
const ROOT = 'root';
const LAYOUT = 'layout';
const GROUP = 'group';

const share = (pixels: number, of: number) => Math.min(0.45, Math.max(LEAST_SHARE, pixels / of));

const fromNode = (node: RegionNode, collapsed: boolean): Group | Grid => {
    if (node.type === 'group') {
        const group: Group = { type: 'group', id: node.id, tabs: node.tabs, active: node.active };
        if (collapsed) group.collapsed = true;
        return group;
    }
    const row = node.dir === 'row';
    return {
        type: 'grid',
        rows: row ? [1] : [...node.sizes],
        cols: row ? [...node.sizes] : [1],
        cells: node.children.map((child, at) => ({
            row: row ? 0 : at,
            col: row ? at : 0,
            rowSpan: 1,
            colSpan: 1,
            node: fromNode(child, collapsed),
        })),
    };
};

// `name`: the layout tab's.
const windowOf = (grid: Grid, focus: string, name: string, rest: Pick<Stored, 'lastChat' | 'recent'>): Stored => {
    const groups = groupsOf(grid);
    const open = groups.filter((group) => group.collapsed !== true);
    const focused = open.find((group) => group.id === focus) ?? open[0] ?? groups[0]!;
    const layout: LayoutTab = { id: LAYOUT, kind: 'layout', name, grid, focus: focused.id };
    const window: Stored = {
        root: newGroup<StoredTab>(ROOT, [layout]),
        focus: focused.id,
        lastChat: rest.lastChat,
        recent: rest.recent,
    };
    const has = new Set(allGroups(window).flatMap(({ group }) => group.tabs.map((tab) => tab.id)));
    if (window.lastChat !== null && !has.has(window.lastChat)) window.lastChat = null;
    window.recent = window.recent.filter((id) => has.has(id));
    return window;
};

// One layout tab: main in the middle column, left and right regions in columns of their own spanning every row, and
// bottom under main. A hidden region's groups are collapsed.
export const fromRegions = (old: RegionsForm, name: string): Stored => {
    const { areas, shown, size } = old;
    const main = fromNode(areas.main, false);
    const sides = (['left', 'right', 'bottom'] as const).filter((side) => areas[side] !== null);
    if (sides.length === 0) {
        const grid = main.type === 'grid' ? main : singleGrid(main);
        return windowOf(grid, old.focus, name, old);
    }
    const left = areas.left ? share(size.left, REFERENCE.width) : 0;
    const right = areas.right ? share(size.right, REFERENCE.width) : 0;
    const bottom = areas.bottom ? share(size.bottom, REFERENCE.height) : 0;
    const cols = [...(areas.left ? [left] : []), 1 - left - right, ...(areas.right ? [right] : [])];
    const rows = [1 - bottom, ...(areas.bottom ? [bottom] : [])];
    const mid = areas.left ? 1 : 0;
    const grid: Grid = {
        type: 'grid',
        rows,
        cols,
        cells: [{ row: 0, col: mid, rowSpan: 1, colSpan: 1, node: main }],
    };
    if (areas.left)
        grid.cells.push({ row: 0, col: 0, rowSpan: rows.length, colSpan: 1, node: fromNode(areas.left, !shown.left) });
    if (areas.right)
        grid.cells.push({
            row: 0,
            col: mid + 1,
            rowSpan: rows.length,
            colSpan: 1,
            node: fromNode(areas.right, !shown.right),
        });
    if (areas.bottom)
        grid.cells.push({ row: 1, col: mid, rowSpan: 1, colSpan: 1, node: fromNode(areas.bottom, !shown.bottom) });
    return windowOf(grid, old.focus, name, old);
};

export const fromFlat = (old: FlatForm, name: string): Stored => {
    const group = newGroup(GROUP, old.tabs);
    if (old.tabs.some((tab) => tab.id === old.active)) group.active = old.active;
    return windowOf(singleGrid(group), GROUP, name, {
        lastChat: old.lastChat,
        recent: group.active === null ? [] : [group.active],
    });
};
