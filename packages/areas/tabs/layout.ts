import type { Area, Direction, Side } from './protocol.ts';

// `page`, `target`, `pinned` and `preview` as `Tab`'s. An empty tab (`new`) has no session: what it shows is the
// window's. A group has at most one preview tab.
export type StoredTab =
    | { id: string; kind: 'new'; pinned?: true }
    | { id: string; kind: 'chat'; session: string; pinned?: true; preview?: true }
    | { id: string; kind: 'page'; session: string; page: string; target: string | null; pinned?: true; preview?: true };

export type SessionTab = Exclude<StoredTab, { kind: 'new' }>;
export type PageTab = Extract<StoredTab, { kind: 'page' }>;
export type ChatTab = Extract<StoredTab, { kind: 'chat' }>;

// One tab strip and the body of its active tab; `active` is null while it has no tabs, which only the main area's last
// group can be.
export type Group = { type: 'group'; id: string; tabs: StoredTab[]; active: string | null };
// Groups side by side (`row`) or one over another (`column`). `sizes`: each child's share of the split, summing to 1.
// A split always has two children or more.
export type Split = { type: 'split'; dir: 'row' | 'column'; children: Node[]; sizes: number[] };
export type Node = Group | Split;

// A window as it is kept, keyed by its home session. The main area always has a group; a side area has nodes while it
// holds tabs and is null once its last tab goes. `shown`: whether a side area is drawn, its tabs kept while it isn't.
// `size`: a side area's width, the bottom one's height, in CSS pixels. `focus`: the group the user was in last, whose
// active tab is the window's. `lastChat`: the chat tab the user was in last, which pages acting on a chat act on unless
// they target another. `placed`: by page, the area its tab was last opened or moved to. `recent`: the tabs by when the
// user was last in them, the latest first.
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

// A side area's size when it is first drawn, and the bounds a resize is kept within, in CSS pixels.
export const SIZE = { initial: 320, least: 160, most: 1600 };
// The least share of a split a child is resized to.
const LEAST_SHARE = 0.05;

const newGroup = (id: string, tabs: StoredTab[] = []): Group => ({
    type: 'group',
    id,
    tabs,
    active: tabs[0]?.id ?? null,
});

// `group`: the main area's group's id.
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

// Every group of the window with its area, main's first.
export const allGroups = (window: Stored): { group: Group; area: Area }[] =>
    AREAS.flatMap((area) => groupsOf(window.areas[area]).map((group) => ({ group, area })));

// Every tab of the window with its group and area, main's first, each group's in its strip's order.
export const placed = (window: Stored): { tab: StoredTab; group: Group; area: Area }[] =>
    allGroups(window).flatMap(({ group, area }) => group.tabs.map((tab) => ({ tab, group, area })));

export const allTabs = (window: Stored): StoredTab[] => placed(window).map(({ tab }) => tab);

export const findTab = (window: Stored, id: string | null) => placed(window).find(({ tab }) => tab.id === id) ?? null;

export const findGroup = (window: Stored, id: string | null) =>
    allGroups(window).find(({ group }) => group.id === id) ?? null;

export const activeIn = (group: Group | null): StoredTab | null =>
    group?.tabs.find((tab) => tab.id === group.active) ?? null;

// The group the user was in last; main's first if that one is gone.
export const focusedOf = (window: Stored): { group: Group; area: Area } =>
    findGroup(window, window.focus) ?? { group: groupsOf(window.areas.main)[0]!, area: 'main' };

// The window's active tab: the focused group's.
export const activeOf = (window: Stored): StoredTab | null => activeIn(focusedOf(window).group);

// The group of `area` that opens there land in: the focused one if it is in the area, else the area's first; null for
// a side area with no tabs.
export const groupOf = (window: Stored, area: Area): Group | null => {
    const focused = focusedOf(window);
    return focused.area === area ? focused.group : (groupsOf(window.areas[area])[0] ?? null);
};

export const chatTabOf = (window: Stored) => allTabs(window).find(isChat) ?? null;

// The active tab when it is a chat tab, else the first chat tab.
const activeChatOf = (window: Stored) => {
    const active = activeOf(window);
    return active && isChat(active) ? active : chatTabOf(window);
};

// The chat tab the user was in last, else the active or first chat tab.
export const lastChatOf = (window: Stored) =>
    allTabs(window)
        .filter(isChat)
        .find((tab) => tab.id === window.lastChat) ?? activeChatOf(window);

// Shows the tab: active in its group, which is focused, its area drawn; a chat tab is then the one the user was in
// last.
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

// `groupOf`, with a group made for a side area with none; the area is drawn.
export const groupIn = (window: Stored, area: Area, newId: () => string): Group => {
    if (area !== 'main') window.shown[area] = true;
    const group = groupOf(window, area);
    if (group) return group;
    const made = newGroup(newId());
    window.areas[area] = made;
    return made;
};

// Puts `tab` in the group where it opens from `from`, a tab of that group: in `from`'s place when it is an empty tab,
// which turns into what is opened (pinned if it was), else right of it; last when `from` is null.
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

// The path of child indexes from the area's root to `node`, or null if it isn't there.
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

// Takes the group out of its area. Its split's other children take its share; a split left with one child is
// replaced by it. A side area left with no groups is null and no longer drawn. Focus goes to the group that took the
// removed one's place, else main's. The main area's last group stays.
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

// Takes the tab out of its group, which shows the first tab right of it if it was showing it, else the last left of
// it, else none; a group left with no tabs goes (`dropGroup`).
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

// Moves the tab into a new group beside `beside`, the side `side` of it, and shows it there. False when that would
// leave a group with no tabs where it was: the tab is `beside`'s only one.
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

// Gives the split at `path` in `area` the children's shares `sizes`, scaled to sum to 1, each at least `LEAST_SHARE`.
// False when there is no split there or `sizes` doesn't have one share per child.
export const resize = (window: Stored, area: Area, path: readonly number[], sizes: readonly number[]): boolean => {
    const node = nodeAt(window.areas[area], path);
    if (node?.type !== 'split' || sizes.length !== node.children.length) return false;
    const floored = sizes.map((size) => Math.max(LEAST_SHARE, size));
    const sum = floored.reduce((a, b) => a + b, 0);
    node.sizes = floored.map((size) => size / sum);
    return true;
};
