import type { Client } from '@st/page/client';
import type { Command } from '@st/page/commands';
import { VIEW } from '../protocol.ts';
import type { Area, Direction, ListView, NodeView, Side, Tab } from '../protocol.ts';

export type OldPage = {
    // Whether the tab can close now: the old page says why not itself.
    mayClose(tab: Tab): boolean;
    failed(message: string): void;
    // A tab is shown: what covers the main area gives way to it.
    shown(): void;
};

// How a page's tab is drawn: its name, and its icon's Font Awesome class. `bySubject`: the page shows a thing, opened
// from where the thing is (`tabs.openPage` with `subject`); it has no command that opens it bare.
export type PageLabel = { label: string; icon: string; bySubject?: boolean };

export type Many = { which: 'others' | 'right'; of: string } | { which: 'all'; group: string };

// What can be done to a tab now, by name, for its menu and, for the active tab, the palette.
export type TabAction = { name: string; label: string; run: () => void };

export const SIDES = ['left', 'right', 'bottom'] as const satisfies readonly Side[];

// The window's tabs as the strips, the list and the palette act on them. Input that shows a tab first tells the old
// page, as a click outside what covers the main area would.
export function tabsModel(options: {
    client: Client;
    old: OldPage;
    pages: Record<string, PageLabel>;
    t: (text: string) => string;
}) {
    const { client, old, t } = options;
    const view = client.view<ListView>(VIEW);
    const act = async (type: string, payload: unknown) => {
        const result = await client.send(type, payload);
        if (!result.ok) old.failed(result.error);
    };
    const title = (tab: Tab) => {
        if (tab.kind === 'new') return t('New tab');
        if (tab.kind === 'chat') return tab.title?.name ?? t('New chat');
        const page = options.pages[tab.page ?? '']?.label ?? tab.page ?? '';
        return tab.subject === null ? page : `${page} · ${tab.subject}`;
    };
    const icon = (tab: Tab) => {
        if (tab.kind === 'new') return 'fa-compass';
        if (tab.kind === 'chat') return 'fa-comments';
        return options.pages[tab.page ?? '']?.icon ?? 'fa-file';
    };
    const tabsOf = (list: ListView, group: string) => list.tabs.filter((tab) => tab.group === group);
    const activeTab = (list: ListView) => list.tabs.find((tab) => tab.id === list.active) ?? null;
    const close = (tab: Tab) => {
        if (!old.mayClose(tab)) return;
        if (view()?.active === tab.id) old.shown();
        void act('tabs.close', { id: tab.id });
    };
    const activate = (tab: Tab) => {
        const list = view();
        old.shown();
        if (tab.id !== list?.active || list.listOpen) void act('tabs.activate', { id: tab.id });
    };
    // The tabs `tabs.closeMany` closes, picked as the server picks them, so the old page is asked first about its chat.
    const closing = (list: ListView, many: Many) => {
        const group = many.which === 'all' ? many.group : list.tabs.find((tab) => tab.id === many.of)?.group;
        const tabs = group === undefined ? [] : tabsOf(list, group);
        const at = many.which === 'right' ? tabs.findIndex((tab) => tab.id === many.of) + 1 : 0;
        return tabs.slice(at).filter((tab) => !tab.pinned && (many.which === 'all' || tab.id !== many.of));
    };
    const closeMany = (many: Many) => {
        const list = view();
        if (!list) return;
        const closed = closing(list, many);
        const chat = closed.find((tab) => tab.kind === 'chat');
        if (chat && !old.mayClose(chat)) return;
        if (closed.some((tab) => tab.id === list.active)) old.shown();
        void act('tabs.closeMany', many);
    };
    // Makes a preview tab permanent, as typing in it or double-clicking its title does.
    const keep = (tab: Tab) => {
        if (tab.preview) void act('tabs.keep', { id: tab.id });
    };
    const newTab = (group?: string) => {
        old.shown();
        void act('tabs.new', group === undefined ? {} : { group });
    };
    const move = (tab: Tab, to: { group?: string; area?: Area; to: number }) => {
        old.shown();
        void act('tabs.move', { id: tab.id, ...to });
    };
    const split = (tab: Tab, side: Direction) => {
        old.shown();
        void act('tabs.split', { id: tab.id, group: tab.group, side });
    };
    const areaNames: Record<Area, string> = {
        main: t('Move to the main area'),
        left: t('Move to the left area'),
        right: t('Move to the right area'),
        bottom: t('Move to the bottom area'),
    };
    const actionsOf = (tab: Tab): TabAction[] => {
        const list = view();
        const others: Many = { which: 'others', of: tab.id };
        const right: Many = { which: 'right', of: tab.id };
        const all: Many = { which: 'all', group: tab.group };
        const closes = (many: Many) => list !== undefined && closing(list, many).length > 0;
        const splits = list !== undefined && tabsOf(list, tab.group).length > 1;
        // The chat tab stays in the main area (`tabs.move`).
        const movesTo = (area: Area) => tab.area !== area && (tab.kind !== 'chat' || area === 'main');
        const capitalized = (name: string) => `${name[0]!.toUpperCase()}${name.slice(1)}`;
        const actions: (TabAction | false)[] = [
            {
                name: 'pin',
                label: tab.pinned ? t('Unpin tab') : t('Pin tab'),
                run: () => void act('tabs.pin', { id: tab.id, pinned: !tab.pinned }),
            },
            tab.page !== null && {
                name: 'another',
                label: t('Open another tab of this page'),
                run: () => {
                    old.shown();
                    void act('tabs.openPage', { page: tab.page, from: tab.id, new: true });
                },
            },
            splits && { name: 'splitRight', label: t('Split right'), run: () => split(tab, 'right') },
            splits && { name: 'splitDown', label: t('Split down'), run: () => split(tab, 'down') },
            ...(['main', ...SIDES] as const).map(
                (area) =>
                    movesTo(area) && {
                        name: `moveTo${capitalized(area)}`,
                        label: areaNames[area],
                        run: () => move(tab, { area, to: Number.MAX_SAFE_INTEGER }),
                    },
            ),
            { name: 'close', label: t('Close tab'), run: () => close(tab) },
            closes(others) && { name: 'closeOthers', label: t('Close other tabs'), run: () => closeMany(others) },
            closes(right) && { name: 'closeRight', label: t('Close tabs to the right'), run: () => closeMany(right) },
            closes(all) && { name: 'closeAll', label: t('Close all tabs'), run: () => closeMany(all) },
        ];
        return actions.filter((action) => action !== false);
    };
    const activeAction = (name: string) => {
        const list = view();
        const tab = list && activeTab(list);
        return tab ? actionsOf(tab).find((action) => action.name === name) : undefined;
    };
    const paletteAction = (name: string, label: string): Command => ({
        id: `tab.${name}`,
        label,
        category: t('Tabs'),
        when: () => activeAction(name) !== undefined,
        run: () => activeAction(name)?.run(),
    });
    // The tabs each group of `node` shows.
    const shownIn = (node: NodeView | null): string[] =>
        node === null
            ? []
            : node.type === 'group'
              ? node.active === null
                  ? []
                  : [node.active]
              : node.children.flatMap(shownIn);
    // The shown side area one of whose groups shows a tab of the page, if there is one.
    const sideShowing = (list: ListView, page: string) =>
        SIDES.find(
            (side) =>
                list.shown[side] &&
                shownIn(list.areas[side]).some((id) => list.tabs.find((tab) => tab.id === id)?.page === page),
        );
    // Whether the page is in sight: the window's active tab, or shown in a shown side area.
    const showsPage = (page: string) => {
        const list = view();
        if (!list) return false;
        return list.tabs.find((tab) => tab.id === list.active)?.page === page || sideShowing(list, page) !== undefined;
    };
    // A page's "open" (the rail's, the palette's): a side area showing the page is hidden, as its rail entry toggles it;
    // else the tab of it the user was in last is shown, or one is opened (`tabs.openPage`). `separate`: a tab of its
    // own, opened from the active tab, whatever shows the page.
    const openPage = (page: string, separate = false) => {
        const list = view();
        if (!list) return;
        const side = separate ? undefined : sideShowing(list, page);
        old.shown();
        if (side !== undefined) void act('tabs.showArea', { area: side, shown: false });
        else void act('tabs.openPage', { page, from: list.active, ...(separate ? { new: true } : {}) });
    };
    // "Open" and "Open in a new tab" for each page, which the rail's entries are.
    const pageCommands = (): Command[] =>
        Object.entries(options.pages).flatMap(([page, { label, icon, bySubject }]): Command[] =>
            bySubject === true
                ? []
                : [
                      {
                          id: `page.open.${page}`,
                          label,
                          category: t('Pages'),
                          icon,
                          run: () => openPage(page),
                      },
                      {
                          id: `page.openNew.${page}`,
                          label: `${label}: ${t('Open in a new tab')}`,
                          category: t('Pages'),
                          icon,
                          run: () => openPage(page, true),
                      },
                  ],
        );
    const showArea = (side: Side, shown: boolean) => {
        old.shown();
        void act('tabs.showArea', { area: side, shown });
    };
    const sideNames: Record<Side, string> = {
        left: t('Show or hide the left area'),
        right: t('Show or hide the right area'),
        bottom: t('Show or hide the bottom area'),
    };
    // The palette's commands on the tabs: those on the active tab, and showing or hiding each side area holding tabs.
    const commands = (): Command[] => [
        { id: 'tab.new', label: t('New tab'), category: t('Tabs'), keys: ['alt+n'], run: () => newTab() },
        paletteAction('pin', t('Pin or unpin tab')),
        paletteAction('another', t('Open another tab of this page')),
        paletteAction('splitRight', t('Split right')),
        paletteAction('splitDown', t('Split down')),
        paletteAction('moveToMain', areaNames.main),
        paletteAction('moveToLeft', areaNames.left),
        paletteAction('moveToRight', areaNames.right),
        paletteAction('moveToBottom', areaNames.bottom),
        paletteAction('close', t('Close tab')),
        paletteAction('closeOthers', t('Close other tabs')),
        paletteAction('closeRight', t('Close tabs to the right')),
        paletteAction('closeAll', t('Close all tabs')),
        ...SIDES.map((side): Command => ({
            id: `layout.toggle.${side}`,
            label: sideNames[side],
            category: t('Tabs'),
            when: () => (view()?.areas[side] ?? null) !== null,
            run: () => showArea(side, view()?.shown[side] !== true),
        })),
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
        move,
        showArea,
        actionsOf,
        commands,
        pageCommands,
        openPage,
        showsPage,
        t,
    };
}

export type TabsModel = ReturnType<typeof tabsModel>;
