import type { Client } from '@st/page/client';
import { closingSettled } from '@st/page/closing';
import type { Command } from '@st/page/commands';
import type { IconName, MenuPlace, Where } from '@st/kit';
import { iconClass, whereOf } from '@st/kit/host';
import { chatName } from '@st/protocol';
import { VIEW } from '../protocol.ts';
import type { Direction, GridView, GroupView, ListView, Tab } from '../protocol.ts';

export type OldPage = {
    failed(message: string): void;
    // Called before a tab is shown, so whatever covers main closes.
    shown(): void;
};

// `bySubject`: the page is only opened for a subject (`tabs.openPage` with `subject`), so
// it gets no open commands.
export type PageLabel = { label: string; icon: IconName; bySubject?: boolean };

export type Many = { which: 'others' | 'right'; of: string } | { which: 'all'; group: string };

// An action available on a tab now, for its menu and, for the active tab, the palette. `icon`: a Font Awesome class.
export type TabAction = { name: string; label: string; icon?: string; run: () => void };

// Opens a menu of the commands; each in `starts` begins a group.
export type OpenMenu = (at: MenuPlace, commands: readonly Command[], starts: ReadonlySet<string>) => void;

// Whether root holds one layout tab alone; its strip, with nothing to choose, isn't drawn then.
export const soleLayout = (list: ListView): boolean => {
    const [only, ...rest] = list.root.tabs;
    return rest.length === 0 && list.tabs.find((tab) => tab.id === only)?.layout != null;
};

export const groupsIn = (grid: GridView): GroupView[] =>
    grid.cells.flatMap(({ node }) => (node.type === 'group' ? [node] : groupsIn(node)));

// The group nearest the grid's top right corner that isn't collapsed: cells of upper rows first, and of a row the
// rightmost first.
export const topEndGroup = (grid: GridView): GroupView | null => {
    const cells = [...grid.cells].sort((a, b) =>
        a.row === b.row ? b.col + b.colSpan - (a.col + a.colSpan) : a.row - b.row,
    );
    for (const { node } of cells) {
        const found = node.type === 'group' ? (node.collapsed ? null : node) : topEndGroup(node);
        if (found !== null) return found;
    }
    return null;
};

// Root's active tab if it is a layout tab.
export const shownLayout = (list: ListView): Tab | null => {
    const tab = list.tabs.find((each) => each.id === list.root.active);
    return tab?.layout ? tab : null;
};

// Groups drawn now: the shown layout tab's, else root.
export const shownGroups = (list: ListView): GroupView[] => {
    const layout = shownLayout(list);
    return layout ? groupsIn(layout.layout!.grid) : [list.root];
};

export const groupOf = (list: ListView, id: string): GroupView | null =>
    [list.root, ...list.tabs.flatMap((tab) => (tab.layout ? groupsIn(tab.layout.grid) : []))].find(
        (group) => group.id === id,
    ) ?? null;

// Active tab id of `group`.
export const groupActive = (list: ListView, group: string): string | null => groupOf(list, group)?.active ?? null;

// Tab state and actions shared by the strips and the palette. Input that shows a tab calls `old.shown()` first, as a
// click outside whatever covers main would.
export function tabsModel(options: {
    client: Client;
    old: OldPage;
    pages: Record<string, PageLabel>;
    t: (text: string) => string;
    // What can be done with what the tab shows.
    shownActions?: (tab: Tab) => readonly TabAction[];
    openMenu?: OpenMenu;
    // Opens the list of the window's open tabs below `button`, or closes it if it is open there.
    toggleTabList?: (button: HTMLElement) => void;
}) {
    const { client, old, t } = options;
    const view = client.view<ListView>(VIEW);
    const act = async (type: string, payload: unknown) => {
        const result = await client.send(type, payload);
        if (!result.ok) old.failed(result.error);
    };
    const title = (tab: Tab) => {
        if (tab.layout) return tab.layout.name;
        if (tab.kind === 'new') return t('New tab');
        if (tab.kind === 'chat') return (tab.title && chatName(tab.title)) ?? t('New tab');
        const page = options.pages[tab.page ?? '']?.label ?? tab.page ?? '';
        return tab.subject === null ? page : `${page} · ${tab.subject}`;
    };
    const icon = (tab: Tab): IconName => {
        if (tab.kind === 'layout') return 'layout';
        if (tab.kind === 'new') return 'start';
        if (tab.kind === 'chat') return 'chat';
        return options.pages[tab.page ?? '']?.icon ?? 'page';
    };
    const tabsOf = (list: ListView, group: string) => list.tabs.filter((tab) => tab.group === group);
    const activeTab = (list: ListView) => list.tabs.find((tab) => tab.id === list.active) ?? null;
    // The tabs closing `tab` closes: a layout tab's own tabs too.
    const closedWith = (list: ListView, tab: Tab): Tab[] =>
        tab.layout ? [tab, ...groupsIn(tab.layout.grid).flatMap((group) => tabsOf(list, group.id))] : [tab];
    // Sends a close once the closed tabs' surfaces have finished what holds it (`AppTab.holdClose`).
    const closeWhenSettled = (closed: readonly Tab[], type: string, payload: unknown) =>
        void closingSettled(closed.map((tab) => tab.session)).then(() => act(type, payload));
    const close = (tab: Tab) => {
        const list = view();
        if (!list) return;
        const closed = closedWith(list, tab);
        if (closed.some((each) => each.id === list.active)) old.shown();
        closeWhenSettled(closed, 'tabs.close', { id: tab.id });
    };
    const activate = (tab: Tab) => {
        const list = view();
        old.shown();
        if (tab.id !== list?.active) void act('tabs.activate', { id: tab.id });
    };
    // Mirrors the server's pick for `tabs.closeMany`, to wait for what holds the closing of those tabs.
    const closing = (list: ListView, many: Many) => {
        const group = many.which === 'all' ? many.group : list.tabs.find((tab) => tab.id === many.of)?.group;
        const tabs = group === undefined ? [] : tabsOf(list, group);
        const at = many.which === 'right' ? tabs.findIndex((tab) => tab.id === many.of) + 1 : 0;
        return tabs.slice(at).filter((tab) => !tab.pinned && (many.which === 'all' || tab.id !== many.of));
    };
    const closeMany = (many: Many) => {
        const list = view();
        if (!list) return;
        const closed = closing(list, many).flatMap((tab) => closedWith(list, tab));
        if (closed.some((tab) => tab.id === list.active)) old.shown();
        closeWhenSettled(closed, 'tabs.closeMany', many);
    };
    const closeGroup = (group: string) => {
        const list = view();
        if (!list) return;
        old.shown();
        closeWhenSettled(
            tabsOf(list, group).flatMap((tab) => closedWith(list, tab)),
            'tabs.closeGroup',
            { group },
        );
    };
    const keep = (tab: Tab) => {
        if (tab.preview) void act('tabs.keep', { id: tab.id });
    };
    const newTab = (group?: string) => {
        old.shown();
        void act('tabs.new', group === undefined ? {} : { group });
    };
    const reopen = () => {
        old.shown();
        void act('tabs.reopen', {});
    };
    const newLayout = () => {
        old.shown();
        void act('tabs.newLayout', { name: t('Layout') });
    };
    const rename = (tab: Tab) => {
        const name = window.prompt(t('Layout name'), tab.layout?.name ?? '');
        if (name !== null && name.trim() !== '') void act('tabs.rename', { id: tab.id, name: name.trim() });
    };
    const move = (tab: Tab, to: { group?: string; to: number }) => {
        old.shown();
        return act('tabs.move', { id: tab.id, ...to });
    };
    const split = (tab: Tab, side: Direction) => {
        old.shown();
        void act('tabs.split', { id: tab.id, group: tab.group, side });
    };
    const collapse = (group: string, collapsed: boolean) => {
        old.shown();
        void act('tabs.collapse', { group, collapsed });
    };
    // Groups a content tab can move to, from the one after its own: the shown layout tab's groups, then root if its strip is
    // drawn.
    const targets = (list: ListView, tab: Tab): GroupView[] => {
        const layout = shownLayout(list);
        const all = [...(layout ? groupsIn(layout.layout!.grid) : []), ...(soleLayout(list) ? [] : [list.root])];
        const at = all.findIndex((group) => group.id === tab.group);
        return [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))];
    };
    const groupName = (list: ListView, group: GroupView) => {
        if (group.id === list.root.id) return t('Move to Tab Bar');
        const layout = shownLayout(list);
        const at = layout ? groupsIn(layout.layout!.grid).findIndex((each) => each.id === group.id) : -1;
        return `${t('Move to Group')} ${at + 1}`;
    };
    const inLayout = (list: ListView, group: string) => group !== list.root.id;
    const actionsOf = (tab: Tab): TabAction[] => {
        const list = view();
        const others: Many = { which: 'others', of: tab.id };
        const right: Many = { which: 'right', of: tab.id };
        const all: Many = { which: 'all', group: tab.group };
        const closes = (many: Many) => list !== undefined && closing(list, many).length > 0;
        const splits = list !== undefined && inLayout(list, tab.group) && tabsOf(list, tab.group).length > 1;
        const actions: (TabAction | false)[] = [
            {
                name: 'pin',
                label: tab.pinned ? t('Unpin Tab') : t('Pin Tab'),
                run: () => void act('tabs.pin', { id: tab.id, pinned: !tab.pinned }),
            },
            tab.layout !== null && { name: 'rename', label: t('Rename Layout'), run: () => rename(tab) },
            tab.session !== null && {
                name: 'another',
                label: t('Duplicate Tab'),
                run: () => {
                    old.shown();
                    void act('tabs.duplicate', { id: tab.id });
                },
            },
            splits && { name: 'splitRight', label: t('Split Right'), run: () => split(tab, 'right') },
            splits && { name: 'splitDown', label: t('Split Down'), run: () => split(tab, 'down') },
            ...(tab.layout || !list
                ? []
                : targets(list, tab).map((group, index) => ({
                      name: index === 0 ? 'moveToNextGroup' : `moveTo.${group.id}`,
                      label: groupName(list, group),
                      run: () => move(tab, { group: group.id, to: Number.MAX_SAFE_INTEGER }),
                  }))),
            { name: 'close', label: t('Close Tab'), run: () => close(tab) },
            closes(others) && { name: 'closeOthers', label: t('Close Other Tabs'), run: () => closeMany(others) },
            closes(right) && { name: 'closeRight', label: t('Close Tabs to the Right'), run: () => closeMany(right) },
            closes(all) && { name: 'closeAll', label: t('Close All Tabs'), run: () => closeMany(all) },
            list?.canReopen === true && { name: 'reopen', label: t('Reopen Closed Tab'), run: reopen },
        ];
        return actions.filter((action) => action !== false);
    };
    const openMenu = (tab: Tab, at: MenuPlace) => {
        const command = ({ name, ...action }: TabAction): Command => ({
            id: `tabMenu.${name}`,
            category: t('Tabs'),
            ...action,
        });
        const shown = options.shownActions?.(tab) ?? [];
        options.openMenu?.(
            at,
            [...shown, ...actionsOf(tab)].map(command),
            new Set(['tabMenu.pin', 'tabMenu.close', 'tabMenu.reopen']),
        );
    };
    const activeAction = (name: string) => {
        const list = view();
        const tab = list && activeTab(list);
        return tab ? actionsOf(tab).find((action) => action.name === name) : undefined;
    };
    const paletteAction = (name: string, label: string, keys?: string[]): Command => ({
        id: `tab.${name}`,
        label,
        category: t('Tabs'),
        ...(keys ? { keys } : {}),
        when: () => activeAction(name) !== undefined,
        run: () => activeAction(name)?.run(),
    });
    // The focused group if it is in a layout tab.
    const focusedInLayout = () => {
        const list = view();
        return list && inLayout(list, list.focus) ? list.focus : null;
    };
    // Shows the active tab of the next group of the shown layout tab, wrapping around.
    const focusNext = () => {
        const list = view();
        if (!list) return;
        const groups = shownGroups(list).filter((group) => !group.collapsed && group.active !== null);
        const at = groups.findIndex((group) => group.id === list.focus);
        const next = groups[(at + 1) % groups.length];
        if (next && next.id !== list.focus) {
            old.shown();
            void act('tabs.activate', { id: next.active });
        }
    };
    const collapsedGroups = () => {
        const list = view();
        return list ? shownGroups(list).filter((group) => group.collapsed) : [];
    };
    // Whether `page` is visible: active in a drawn group.
    const showsPage = (page: string) => {
        const list = view();
        if (!list) return false;
        return shownGroups(list).some(
            (group) => !group.collapsed && list.tabs.find((tab) => tab.id === group.active)?.page === page,
        );
    };
    // "Open" from the rail or palette: `tabs.openPage` from the active tab, or always in a new tab.
    const openPage = (page: string, where: Where = 'here') => {
        const list = view();
        if (!list) return;
        old.shown();
        void act('tabs.openPage', { page, from: list.active, ...(where === 'newTab' ? { new: true } : {}) });
    };
    // "Open" and "Open in a new tab" for each page; the rail shows these. The palette has the first alone, which opens
    // in a new tab with Ctrl or the middle button (`whereOf`).
    const pageCommands = (): Command[] =>
        Object.entries(options.pages).flatMap(([page, { label, icon, bySubject }]): Command[] =>
            bySubject === true
                ? []
                : [
                      {
                          id: `page.open.${page}`,
                          label,
                          category: t('Pages'),
                          icon: iconClass(icon),
                          run: (event) => openPage(page, whereOf(event as MouseEvent | KeyboardEvent)),
                      },
                      {
                          id: `page.openNew.${page}`,
                          label: `${label}: ${t('Open in a new tab')}`,
                          category: t('Pages'),
                          icon: iconClass(icon),
                          unsought: true,
                          run: () => openPage(page, 'newTab'),
                      },
                  ],
        );
    const category = t('Tabs');
    // Palette commands: actions on the active tab and on the focused group, and layout tabs.
    const commands = (): Command[] => [
        { id: 'tab.new', label: t('New Tab'), category, keys: ['alt+n'], run: () => newTab() },
        { id: 'tab.newLayout', label: t('New Layout Tab'), category, keys: ['alt+l'], run: newLayout },
        {
            id: 'tab.reopen',
            label: t('Reopen Closed Tab'),
            category,
            keys: ['alt+shift+t'],
            when: () => view()?.canReopen === true,
            run: reopen,
        },
        paletteAction('pin', t('Pin or Unpin Tab')),
        paletteAction('another', t('Duplicate Tab')),
        paletteAction('splitRight', t('Split Tab Right'), ['alt+\\']),
        paletteAction('splitDown', t('Split Tab Down'), ['alt+-']),
        paletteAction('moveToNextGroup', t('Move Tab to Next Group'), ['alt+m']),
        {
            id: 'tab.focusNextGroup',
            label: t('Focus Next Tab Group'),
            category,
            keys: ['alt+g'],
            when: () => {
                const list = view();
                return list !== undefined && shownGroups(list).length > 1;
            },
            run: focusNext,
        },
        {
            id: 'tab.collapseGroup',
            label: t('Collapse Tab Group'),
            category,
            keys: ['alt+c'],
            when: () => focusedInLayout() !== null,
            run: () => {
                const group = focusedInLayout();
                if (group !== null) collapse(group, true);
            },
        },
        {
            id: 'tab.restoreGroups',
            label: t('Restore Collapsed Tab Groups'),
            category,
            keys: ['alt+shift+c'],
            when: () => collapsedGroups().length > 0,
            run: () => {
                for (const group of collapsedGroups()) collapse(group.id, false);
            },
        },
        {
            id: 'tab.closeGroup',
            label: t('Close Tab Group'),
            category,
            when: () => focusedInLayout() !== null,
            run: () => {
                const group = focusedInLayout();
                if (group !== null) closeGroup(group);
            },
        },
        {
            id: 'tab.renameLayout',
            label: t('Rename Layout'),
            category,
            when: () => {
                const list = view();
                return list !== undefined && shownLayout(list) !== null;
            },
            run: () => {
                const list = view();
                const layout = list && shownLayout(list);
                if (layout) rename(layout);
            },
        },
        paletteAction('close', t('Close Tab')),
        paletteAction('closeOthers', t('Close Other Tabs')),
        paletteAction('closeRight', t('Close Tabs to the Right')),
        paletteAction('closeAll', t('Close All Tabs')),
    ];
    return {
        view,
        act,
        title,
        icon,
        tabsOf,
        activeTab,
        close,
        activate,
        closeMany,
        keep,
        newTab,
        newLayout,
        move,
        collapse,
        openMenu,
        toggleTabList: (button: HTMLElement) => options.toggleTabList?.(button),
        commands,
        pageCommands,
        openPage,
        showsPage,
        t,
    };
}

export type TabsModel = ReturnType<typeof tabsModel>;
