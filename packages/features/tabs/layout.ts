import type { Axis, Direction } from './protocol.ts';

// `page`, `target`, `pinned` and `preview` mean what they do in `Tab`. An empty tab (`new`) has no session; it shows
// the window's home session. A group has at most one preview tab.
export type ContentTab =
    | { id: string; kind: 'new'; pinned?: true }
    | { id: string; kind: 'chat'; session: string; pinned?: true; preview?: true }
    | { id: string; kind: 'page'; session: string; page: string; target: string | null; pinned?: true; preview?: true };

// Only in the window's root group. `focus`: id of the group in `grid` that was focused last.
export type LayoutTab = { id: string; kind: 'layout'; name: string; grid: Grid; focus: string; pinned?: true };

export type StoredTab = ContentTab | LayoutTab;
export type SessionTab = Exclude<ContentTab, { kind: 'new' }>;
export type PageTab = Extract<ContentTab, { kind: 'page' }>;
export type ChatTab = Extract<ContentTab, { kind: 'chat' }>;

// One tab strip and its active tab's body. `active` is null only when `tabs` is empty. `collapsed`: only the strip's
// stand-in is drawn; the tabs are kept.
export type Group<T extends StoredTab = ContentTab> = {
    type: 'group';
    id: string;
    tabs: T[];
    active: string | null;
    collapsed?: true;
};

// `rows`, `cols`: track sizes as shares, each axis summing to 1. Invariants: `cells` tile the tracks exactly; a grid
// nested in a cell has at least two cells.
export type Grid = { type: 'grid'; rows: number[]; cols: number[]; cells: Cell[] };
// Covers rows `row` to `row + rowSpan - 1` and cols `col` to `col + colSpan - 1`.
export type Cell = { row: number; col: number; rowSpan: number; colSpan: number; node: Group | Grid };

// A stored window, keyed by its home session. `root`: the window's top strip; the only group that holds layout tabs.
// `focus`: id of the focused group: a group of the shown layout tab if `root`'s active tab is one, else `root`. Its
// active tab is the window's. `lastChat`: last active chat tab, which pages acting on a chat use unless they have a
// `target`. `recent`: content tab ids, most recently active first. `closed`: by page, the session of the page's tab
// closed last, kept so a new tab of the page can start as it was. `reopen`: tabs the user closed, last closed last, with
// where each was, for `tabs.reopen`; their sessions are kept.
export type Stored = {
    root: Group<StoredTab>;
    focus: string;
    lastChat: string | null;
    recent: string[];
    closed: Record<string, string>;
    reopen?: { tab: SessionTab; group: string; index: number }[];
};

// Where a tab or group is: `layout` is the layout tab whose grid holds the group, or null for `root`.
export type Located = { tab: StoredTab; group: Group<StoredTab>; layout: LayoutTab | null };
export type GroupAt = { group: Group<StoredTab>; layout: LayoutTab | null };

// Minimum track share after a resize or split.
const LEAST_SHARE = 0.05;

export const newGroup = <T extends StoredTab>(id: string, tabs: T[] = []): Group<T> => ({
    type: 'group',
    id,
    tabs,
    active: tabs[0]?.id ?? null,
});

export const singleGrid = (node: Group | Grid): Grid => ({
    type: 'grid',
    rows: [1],
    cols: [1],
    cells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 1, node }],
});

export const newLayout = (id: string, name: string, group: Group): LayoutTab => ({
    id,
    kind: 'layout',
    name,
    grid: singleGrid(group),
    focus: group.id,
});

// One layout tab holding one group with `tab`.
export const emptyWindow = (
    ids: { root: string; layout: string; group: string },
    name: string,
    tab: ContentTab | null,
) => {
    const group = newGroup(ids.group, tab ? [tab] : []);
    const window: Stored = {
        root: newGroup<StoredTab>(ids.root, [newLayout(ids.layout, name, group)]),
        focus: group.id,
        lastChat: tab?.kind === 'chat' ? tab.id : null,
        recent: tab ? [tab.id] : [],
        closed: {},
    };
    return window;
};

export const isChat = (tab: StoredTab): tab is ChatTab => tab.kind === 'chat';
export const isLayout = (tab: StoredTab | null | undefined): tab is LayoutTab => tab?.kind === 'layout';
export const isContent = (tab: StoredTab): tab is ContentTab => tab.kind !== 'layout';

export const groupsOf = (grid: Grid): Group[] =>
    grid.cells.flatMap(({ node }) => (node.type === 'group' ? [node] : groupsOf(node)));

// `root` first, then each layout tab's groups.
export const allGroups = (window: Stored): GroupAt[] => [
    { group: window.root, layout: null },
    ...window.root.tabs.filter(isLayout).flatMap((layout) => groupsOf(layout.grid).map((group) => ({ group, layout }))),
];

// Every tab, layout tabs included, group by group as `allGroups` orders them, each group's in strip order.
export const located = (window: Stored): Located[] =>
    allGroups(window).flatMap(({ group, layout }) => group.tabs.map((tab) => ({ tab, group, layout })));

export const contentTabs = (window: Stored): ContentTab[] =>
    located(window).flatMap(({ tab }) => (isContent(tab) ? [tab] : []));

export const findTab = (window: Stored, id: string | null) => located(window).find(({ tab }) => tab.id === id) ?? null;

export const findGroup = (window: Stored, id: string | null) =>
    allGroups(window).find(({ group }) => group.id === id) ?? null;

export const activeIn = <T extends StoredTab>(group: Group<T> | null): T | null =>
    group?.tabs.find((tab) => tab.id === group.active) ?? null;

// `root`'s active tab if it is a layout tab.
export const shownLayout = (window: Stored): LayoutTab | null => {
    const shown = activeIn(window.root);
    return isLayout(shown) ? shown : null;
};

export const focusedOf = (window: Stored): GroupAt =>
    findGroup(window, window.focus) ?? { group: window.root, layout: null };

// Active tab of the focused group; null if it has none.
export const activeOf = (window: Stored): ContentTab | null => {
    const active = activeIn(focusedOf(window).group);
    return active && isContent(active) ? active : null;
};

export const chatTabOf = (window: Stored) => contentTabs(window).find(isChat) ?? null;

// Active tab if it is a chat tab, else the first chat tab.
const activeChatOf = (window: Stored) => {
    const active = activeOf(window);
    return active && isChat(active) ? active : chatTabOf(window);
};

// `lastChat`, else the active or first chat tab.
export const lastChatOf = (window: Stored) =>
    contentTabs(window)
        .filter(isChat)
        .find((tab) => tab.id === window.lastChat) ?? activeChatOf(window);

// Restores `focus`'s invariant (`Stored`) after the shown layout tab or its groups changed.
export const refocus = (window: Stored) => {
    const layout = shownLayout(window);
    if (!layout) {
        window.focus = window.root.id;
        return;
    }
    const groups = groupsOf(layout.grid);
    if (!groups.some((group) => group.id === layout.focus)) layout.focus = groups[0]!.id;
    if (!groups.some((group) => group.id === window.focus)) window.focus = layout.focus;
};

// Shows the tab: a layout tab becomes `root`'s active tab and its last focused group takes focus. A content tab becomes
// its group's active tab, its group is restored if collapsed and focused, and its layout tab is shown; it moves to the
// front of `recent`, and a chat tab becomes `lastChat`.
export const activate = (window: Stored, id: string) => {
    const found = findTab(window, id);
    if (!found) return;
    if (isLayout(found.tab)) {
        window.root.active = id;
        window.focus = found.tab.focus;
        refocus(window);
        return;
    }
    found.group.active = id;
    delete found.group.collapsed;
    if (found.layout) {
        window.root.active = found.layout.id;
        found.layout.focus = found.group.id;
    }
    window.focus = found.group.id;
    if (found.tab.kind === 'chat') window.lastChat = id;
    window.recent = [id, ...window.recent.filter((each) => each !== id)];
};

// Inserts `tab` relative to `from`, a tab of `group`: replaces `from` if it is an empty tab (keeping its pin), else
// goes right of it; appends if `from` is null or not in `group`.
export const place = <T extends StoredTab>(group: Group<T>, tab: T, from: StoredTab | null) => {
    const at = from === null ? -1 : group.tabs.indexOf(from as T);
    if (at < 0) {
        group.tabs.push(tab);
    } else if (from?.kind === 'new') {
        if (from.pinned === true) tab.pinned = true;
        group.tabs[at] = tab;
    } else {
        group.tabs.splice(at + 1, 0, tab);
    }
};

// Removes the tab from its group; an emptied group stays. If it was active, its right neighbor becomes active, else
// its left, else none.
export const remove = (window: Stored, id: string): Located | null => {
    const found = findTab(window, id);
    if (!found) return null;
    const { group } = found;
    const at = group.tabs.indexOf(found.tab);
    group.tabs.splice(at, 1);
    if (group.active === id) group.active = (group.tabs[at] ?? group.tabs[at - 1])?.id ?? null;
    if (window.lastChat === id) window.lastChat = null;
    window.recent = window.recent.filter((each) => each !== id);
    refocus(window);
    return found;
};

// The grid whose cells hold `node` directly, and that cell; null if `node` isn't under `grid`.
const parentOf = (grid: Grid, node: Group | Grid): { grid: Grid; cell: Cell } | null => {
    for (const cell of grid.cells) {
        if (cell.node === node) return { grid, cell };
        if (cell.node.type === 'grid') {
            const found = parentOf(cell.node, node);
            if (found) return found;
        }
    }
    return null;
};

export const gridAt = (grid: Grid, path: readonly number[]): Grid | null => {
    let at: Grid | null = grid;
    for (const index of path) {
        const node: Group | Grid | undefined = at?.cells[index]?.node;
        at = node?.type === 'grid' ? node : null;
    }
    return at;
};

type Span = { start: 'row' | 'col'; span: 'rowSpan' | 'colSpan'; tracks: 'rows' | 'cols' };
const SPANS: Record<Axis, Span> = {
    rows: { start: 'row', span: 'rowSpan', tracks: 'rows' },
    cols: { start: 'col', span: 'colSpan', tracks: 'cols' },
};
const across = (axis: Axis): Axis => (axis === 'rows' ? 'cols' : 'rows');

// Puts `made` beside `cell` on `side`. A cell spanning two or more tracks along the split splits on its middle line;
// one spanning a single track has that track halved, and every other cell over the track spans both halves.
const splitCell = (grid: Grid, cell: Cell, side: Direction, made: Group) => {
    const axis: Axis = side === 'left' || side === 'right' ? 'cols' : 'rows';
    const { start, span, tracks } = SPANS[axis];
    const from = cell[start];
    if (cell[span] === 1) {
        const half = grid[tracks][from]! / 2;
        grid[tracks].splice(from, 1, half, half);
        for (const other of grid.cells) {
            if (other[start] > from) other[start] += 1;
            else if (other[start] + other[span] > from) other[span] += 1;
        }
    }
    const end = from + cell[span];
    const middle = from + Math.floor(cell[span] / 2);
    const after = side === 'right' || side === 'down';
    const added: Cell = { ...cell, node: made };
    const [first, second] = after ? [cell, added] : [added, cell];
    first[start] = from;
    first[span] = middle - from;
    second[start] = middle;
    second[span] = end - middle;
    grid.cells.push(added);
};

// Moves the tab into a new group on side `side` of `beside`, a group of a layout tab, and shows it. False if the tab
// isn't a content tab, `beside` is in no layout, or the tab is `beside`'s only one.
export const split = (window: Stored, id: string, beside: Group, side: Direction, groupId: string): boolean => {
    const found = findTab(window, id);
    const where = findGroup(window, beside.id);
    if (!found || !isContent(found.tab) || !where?.layout) return false;
    if (found.group === beside && beside.tabs.length === 1) return false;
    const tab = found.tab;
    remove(window, id);
    const parent = parentOf(where.layout.grid, beside)!;
    splitCell(parent.grid, parent.cell, side, newGroup(groupId, [tab]));
    activate(window, id);
    return true;
};

// Merges each pair of adjacent tracks whose shared line no cell starts or ends on.
const compact = (grid: Grid) => {
    for (const axis of ['rows', 'cols'] as const) {
        const { start, span, tracks } = SPANS[axis];
        for (let line = grid[tracks].length - 1; line > 0; line--) {
            const used = grid.cells.some((cell) => cell[start] === line || cell[start] + cell[span] === line);
            if (used) continue;
            grid[tracks].splice(line - 1, 2, grid[tracks][line - 1]! + grid[tracks][line]!);
            for (const cell of grid.cells) {
                if (cell[start] >= line) cell[start] -= 1;
                else if (cell[start] + cell[span] > line) cell[span] -= 1;
            }
        }
    }
};

// Cells on one side of `cell` that together cover exactly its edge on that side, each within it; null if there are
// none such.
const takers = (grid: Grid, cell: Cell, axis: Axis, after: boolean): Cell[] | null => {
    const { start, span } = SPANS[axis];
    const other = SPANS[across(axis)];
    const edge = after ? cell[start] + cell[span] : cell[start];
    const from = cell[other.start];
    const to = from + cell[other.span];
    const found = grid.cells.filter(
        (each) => each !== cell && (after ? each[start] === edge : each[start] + each[span] === edge),
    );
    const within = found.filter((each) => each[other.start] >= from && each[other.start] + each[other.span] <= to);
    if (
        within.length !==
        found.filter((each) => each[other.start] < to && each[other.start] + each[other.span] > from).length
    )
        return null;
    const covered = within.reduce((sum, each) => sum + each[other.span], 0);
    return within.length > 0 && covered === to - from ? within : null;
};

// Removes the group's cell; neighbors on one side that exactly cover its edge take its space. A nested grid left with
// one cell is replaced by that cell's node. False if the group is in no layout, is its layout's only group, or no side
// has such neighbors. The group's tabs are the caller's to close first.
export const dropGroup = (window: Stored, id: string): boolean => {
    const where = findGroup(window, id);
    if (!where?.layout || groupsOf(where.layout.grid).length === 1) return false;
    const parent = parentOf(where.layout.grid, where.group as Group)!;
    const { grid, cell } = parent;
    for (const axis of ['cols', 'rows'] as const) {
        for (const after of [true, false]) {
            const taking = takers(grid, cell, axis, after);
            if (!taking) continue;
            const { start, span } = SPANS[axis];
            for (const each of taking) {
                if (!after) each[span] += cell[span];
                else {
                    each[span] += cell[span];
                    each[start] = cell[start];
                }
            }
            grid.cells.splice(grid.cells.indexOf(cell), 1);
            compact(grid);
            if (grid.cells.length === 1 && grid !== where.layout.grid) {
                const holder = parentOf(where.layout.grid, grid)!;
                holder.cell.node = grid.cells[0]!.node;
            }
            refocus(window);
            return true;
        }
    }
    return false;
};

// Collapses or restores the group, a group of a layout tab. Collapsing the focused group focuses the layout's first
// group that isn't collapsed, if any. False if the group is in no layout.
export const collapse = (window: Stored, id: string, collapsed: boolean): boolean => {
    const where = findGroup(window, id);
    if (!where?.layout) return false;
    if (!collapsed) {
        delete where.group.collapsed;
        return true;
    }
    where.group.collapsed = true;
    const open = groupsOf(where.layout.grid).find((group) => group.collapsed !== true);
    if (open && where.layout.focus === id) where.layout.focus = open.id;
    if (open && window.focus === id) window.focus = open.id;
    return true;
};

// Sets the track shares along `axis` of the grid at `path` (cell indexes from the layout's grid): each floored at
// `LEAST_SHARE`, then scaled to sum to 1. False if there is no grid there or `sizes` doesn't have one share per track.
export const resize = (layout: LayoutTab, path: readonly number[], axis: Axis, sizes: readonly number[]): boolean => {
    const grid = gridAt(layout.grid, path);
    if (!grid || sizes.length !== grid[axis].length) return false;
    const floored = sizes.map((size) => Math.max(LEAST_SHARE, size));
    const sum = floored.reduce((a, b) => a + b, 0);
    grid[axis] = floored.map((size) => size / sum);
    return true;
};
