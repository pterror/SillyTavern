import type { Area, Direction, Side } from './protocol.ts';

// `page`, `target`, `pinned` and `preview` mean what they do in `Tab`. An empty tab (`new`) has no session; it shows
// the window's home session. A group has at most one preview tab.
export type StoredTab =
    | { id: string; kind: 'new'; pinned?: true }
    | { id: string; kind: 'chat'; session: string; pinned?: true; preview?: true }
    | { id: string; kind: 'page'; session: string; page: string; target: string | null; pinned?: true; preview?: true };

export type SessionTab = Exclude<StoredTab, { kind: 'new' }>;
export type PageTab = Extract<StoredTab, { kind: 'page' }>;
export type ChatTab = Extract<StoredTab, { kind: 'chat' }>;

// One tab strip and its active tab's body. `active` is null only when `tabs` is empty, which only main's last group
// can be.
export type Group = { type: 'group'; id: string; tabs: StoredTab[]; active: string | null };
// Children side by side (`row`) or stacked (`column`). `sizes`: each child's share, summing to 1. Invariant: at least
// two children.
export type Split = { type: 'split'; dir: 'row' | 'column'; children: Node[]; sizes: number[] };
export type Node = Group | Split;

// A stored window, keyed by its home session. Main always has a group; a side area is null once its last tab goes.
// `shown`: whether a side area is rendered; hiding it keeps its tabs. `size`: side area width (bottom: height), in CSS
// pixels. `focus`: last focused group; its active tab is the window's. `lastChat`: last active chat tab, which pages
// acting on a chat use unless they have a `target`. `placed`: per page id, the area its tab was last opened or moved
// to. `recent`: tab ids, most recently active first.
export type Stored = {
    areas: Record<'main', Node> & Record<Side, Node | null>;
    shown: Record<Side, boolean>;
    size: Record<Side, number>;
    focus: string;
    listOpen: boolean;
    lastChat: string | null;
    placed: Record<string, Area>;
    recent: string[];
};

export const AREAS = ['main', 'left', 'right', 'bottom'] as const satisfies readonly Area[];

// Side area size: initial, and clamp bounds for a resize, in CSS pixels.
export const SIZE = { initial: 320, least: 160, most: 1600 };
// Minimum share of a split child after a resize.
const LEAST_SHARE = 0.05;

const newGroup = (id: string, tabs: StoredTab[] = []): Group => ({
    type: 'group',
    id,
    tabs,
    active: tabs[0]?.id ?? null,
});

// `group`: id of main's group.
export const emptyWindow = (group: string, tab: StoredTab | null): Stored => ({
    areas: { main: newGroup(group, tab ? [tab] : []), left: null, right: null, bottom: null },
    shown: { left: false, right: false, bottom: false },
    size: { left: SIZE.initial, right: SIZE.initial, bottom: SIZE.initial },
    focus: group,
    listOpen: false,
    lastChat: null,
    placed: {},
    recent: tab ? [tab.id] : [],
});

export const isChat = (tab: StoredTab): tab is ChatTab => tab.kind === 'chat';

export const groupsOf = (node: Node | null): Group[] =>
    node === null ? [] : node.type === 'group' ? [node] : node.children.flatMap(groupsOf);

// Groups with their area, main's first.
export const allGroups = (window: Stored): { group: Group; area: Area }[] =>
    AREAS.flatMap((area) => groupsOf(window.areas[area]).map((group) => ({ group, area })));

// Tabs with their group and area, main's first, each group's in strip order.
export const placed = (window: Stored): { tab: StoredTab; group: Group; area: Area }[] =>
    allGroups(window).flatMap(({ group, area }) => group.tabs.map((tab) => ({ tab, group, area })));

export const allTabs = (window: Stored): StoredTab[] => placed(window).map(({ tab }) => tab);

export const findTab = (window: Stored, id: string | null) => placed(window).find(({ tab }) => tab.id === id) ?? null;

export const findGroup = (window: Stored, id: string | null) =>
    allGroups(window).find(({ group }) => group.id === id) ?? null;

export const activeIn = (group: Group | null): StoredTab | null =>
    group?.tabs.find((tab) => tab.id === group.active) ?? null;

// Last focused group; main's first group if that one is gone.
export const focusedOf = (window: Stored): { group: Group; area: Area } =>
    findGroup(window, window.focus) ?? { group: groupsOf(window.areas.main)[0]!, area: 'main' };

// Active tab of the focused group.
export const activeOf = (window: Stored): StoredTab | null => activeIn(focusedOf(window).group);

// Group in `area` that opens land in: the focused group if it is in `area`, else the area's first; null for an empty
// side area.
export const groupOf = (window: Stored, area: Area): Group | null => {
    const focused = focusedOf(window);
    return focused.area === area ? focused.group : (groupsOf(window.areas[area])[0] ?? null);
};

export const chatTabOf = (window: Stored) => allTabs(window).find(isChat) ?? null;

// Active tab if it is a chat tab, else the first chat tab.
const activeChatOf = (window: Stored) => {
    const active = activeOf(window);
    return active && isChat(active) ? active : chatTabOf(window);
};

// `lastChat`, else the active or first chat tab.
export const lastChatOf = (window: Stored) =>
    allTabs(window)
        .filter(isChat)
        .find((tab) => tab.id === window.lastChat) ?? activeChatOf(window);

// Makes the tab active in its group, focuses the group, shows its area, and moves it to the front of `recent`; a chat
// tab becomes `lastChat`. Closes the tab list.
export const activate = (window: Stored, id: string) => {
    const found = findTab(window, id);
    if (!found) return;
    found.group.active = id;
    window.focus = found.group.id;
    if (found.area !== 'main') window.shown[found.area] = true;
    if (found.tab.kind === 'chat') window.lastChat = id;
    window.recent = [id, ...window.recent.filter((each) => each !== id)];
    window.listOpen = false;
};

// `groupOf`, creating a group for an empty side area. Shows the area.
export const groupIn = (window: Stored, area: Area, newId: () => string): Group => {
    if (area !== 'main') window.shown[area] = true;
    const group = groupOf(window, area);
    if (group) return group;
    const made = newGroup(newId());
    window.areas[area] = made;
    return made;
};

// Inserts `tab` relative to `from`, a tab of `group`: replaces `from` if it is an empty tab (keeping its pin), else
// goes right of it; appends if `from` is null or not in `group`.
export const place = (group: Group, tab: SessionTab, from: StoredTab | null) => {
    const at = from === null ? -1 : group.tabs.indexOf(from);
    if (at < 0) {
        group.tabs.push(tab);
    } else if (from?.kind === 'new') {
        if (from.pinned === true) tab.pinned = true;
        group.tabs[at] = tab;
    } else {
        group.tabs.splice(at + 1, 0, tab);
    }
};

// Child indexes from `root` to `node`, or null if `node` isn't under `root`.
const pathTo = (root: Node | null, node: Node): number[] | null => {
    if (root === node) return [];
    if (root?.type !== 'split') return null;
    for (const [index, child] of root.children.entries()) {
        const path = pathTo(child, node);
        if (path) return [index, ...path];
    }
    return null;
};

export const nodeAt = (root: Node | null, path: readonly number[]): Node | null => {
    let node = root;
    for (const index of path) node = node?.type === 'split' ? (node.children[index] ?? null) : null;
    return node;
};

const replace = (window: Stored, area: Area, path: number[], node: Node) => {
    if (path.length === 0) {
        window.areas[area] = node;
        return;
    }
    const parent = nodeAt(window.areas[area], path.slice(0, -1)) as Split;
    parent.children[path.at(-1)!] = node;
};

// Removes the group from its area. Siblings share its size; a split left with one child is replaced by that child. A
// side area left with no groups becomes null and hidden. Focus moves to the area's first group, else main's. Main's
// last group is never removed.
const dropGroup = (window: Stored, area: Area, group: Group) => {
    const path = pathTo(window.areas[area], group)!;
    if (path.length === 0) {
        if (area === 'main') return;
        window.areas[area] = null;
        window.shown[area] = false;
    } else {
        const parentPath = path.slice(0, -1);
        const parent = nodeAt(window.areas[area], parentPath) as Split;
        const at = path.at(-1)!;
        parent.children.splice(at, 1);
        parent.sizes.splice(at, 1);
        const sum = parent.sizes.reduce((a, b) => a + b, 0);
        parent.sizes = parent.sizes.map((size) => size / sum);
        if (parent.children.length === 1) replace(window, area, parentPath, parent.children[0]!);
    }
    if (window.focus === group.id) {
        const sibling = groupsOf(window.areas[area])[0] ?? groupsOf(window.areas.main)[0]!;
        window.focus = sibling.id;
    }
};

// Removes the tab. If it was active, its right neighbor becomes active, else its left, else none. An emptied group is
// dropped (`dropGroup`).
export const remove = (window: Stored, id: string): { tab: StoredTab; group: Group; area: Area } | null => {
    const found = findTab(window, id);
    if (!found) return null;
    const { group } = found;
    const at = group.tabs.indexOf(found.tab);
    group.tabs.splice(at, 1);
    if (group.active === id) group.active = (group.tabs[at] ?? group.tabs[at - 1])?.id ?? null;
    if (group.tabs.length === 0) dropGroup(window, found.area, group);
    if (window.lastChat === id) window.lastChat = null;
    window.recent = window.recent.filter((each) => each !== id);
    return found;
};

// Moves the tab into a new group on side `side` of `beside`, and activates it. False if the tab isn't found or is
// `beside`'s only tab.
export const split = (window: Stored, id: string, beside: Group, side: Direction, groupId: string): boolean => {
    const found = findTab(window, id);
    if (!found || (found.group === beside && beside.tabs.length === 1)) return false;
    remove(window, id);
    const where = findGroup(window, beside.id)!;
    const made = newGroup(groupId, [found.tab]);
    const dir = side === 'left' || side === 'right' ? 'row' : 'column';
    const after = side === 'right' || side === 'down';
    const path = pathTo(window.areas[where.area], beside)!;
    const parent = path.length === 0 ? null : (nodeAt(window.areas[where.area], path.slice(0, -1)) as Split);
    if (parent?.dir === dir) {
        const at = path.at(-1)!;
        const share = parent.sizes[at]! / 2;
        parent.sizes[at] = share;
        parent.children.splice(at + (after ? 1 : 0), 0, made);
        parent.sizes.splice(at + (after ? 1 : 0), 0, share);
    } else {
        const children = after ? [beside, made] : [made, beside];
        replace(window, where.area, path, { type: 'split', dir, children, sizes: [0.5, 0.5] });
    }
    activate(window, id);
    return true;
};

// Sets the child shares of the split at `path` in `area`: each floored at `LEAST_SHARE`, then scaled to sum to 1.
// False if there is no split there or `sizes` doesn't have one share per child.
export const resize = (window: Stored, area: Area, path: readonly number[], sizes: readonly number[]): boolean => {
    const node = nodeAt(window.areas[area], path);
    if (node?.type !== 'split' || sizes.length !== node.children.length) return false;
    const floored = sizes.map((size) => Math.max(LEAST_SHARE, size));
    const sum = floored.reduce((a, b) => a + b, 0);
    node.sizes = floored.map((size) => size / sum);
    return true;
};
