import { For, Show, createSignal, onCleanup } from 'solid-js';
import { AvatarImage } from '@st/page/avatar';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import { useTab, useUi } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { ListView, Tab } from '../protocol.ts';

export type OldPage = {
    // Whether the tab can close now: the old page says why not itself.
    mayClose(tab: Tab): boolean;
    failed(message: string): void;
    // A tab is shown: what covers the main area gives way to it.
    shown(): void;
};

// How a page's tab is drawn: its name, and its icon's Font Awesome class.
export type PageLabel = { label: string; icon: string };

// The tabs, as a strip; at narrow widths (`tabs.css`) as one button naming the active tab that opens them as a list.
// `animated`: whether animated thumbnails are shown, as the animated-thumbnails setting resolves. `menu` opens a tab's
// right-click menu.
export function TabStrip(props: {
    old: OldPage;
    pages: Record<string, PageLabel>;
    animated: () => boolean;
    menu: (anchor: Anchor, commands: readonly Command[]) => void;
}) {
    const { t, commands } = useUi();
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);
    const [dragged, setDragged] = createSignal<string | null>(null);

    const act = async (type: string, payload: unknown) => {
        const result = await client.send(type, payload);
        if (!result.ok) props.old.failed(result.error);
    };
    const chatName = (tab: Tab) => tab.title?.name ?? t('New chat');
    const title = (tab: Tab) => {
        if (tab.kind === 'new') return t('New tab');
        if (tab.kind === 'chat') return chatName(tab);
        const page = props.pages[tab.page ?? '']?.label ?? tab.page ?? '';
        return tab.subject === null ? page : `${page} · ${tab.subject}`;
    };
    const icon = (tab: Tab) => {
        if (tab.kind === 'new') return 'fa-compass';
        if (tab.kind === 'chat') return 'fa-comments';
        return props.pages[tab.page ?? '']?.icon ?? 'fa-file';
    };
    // The strip's input shows a tab as it is handled, as a click outside what covers the main area would.
    const close = (tab: Tab) => {
        if (!props.old.mayClose(tab)) return;
        if (view()?.active === tab.id) props.old.shown();
        void act('tabs.close', { id: tab.id });
    };
    const activate = (list: ListView, tab: Tab) => {
        props.old.shown();
        if (tab.id !== list.active || list.listOpen) void act('tabs.activate', { id: tab.id });
    };
    type Many = { which: 'others' | 'right'; of: string } | { which: 'all' };
    // The tabs `tabs.closeMany` closes, picked as the server picks them, so the old page is asked first about its chat.
    const closing = (list: ListView, many: Many) => {
        const at = many.which === 'right' ? list.tabs.findIndex((tab) => tab.id === many.of) + 1 : 0;
        return list.tabs.slice(at).filter((tab) => !tab.pinned && (many.which === 'all' || tab.id !== many.of));
    };
    const closeMany = (many: Many) => {
        const list = view();
        if (!list) return;
        const closed = closing(list, many);
        const chat = closed.find((tab) => tab.kind === 'chat');
        if (chat && !props.old.mayClose(chat)) return;
        if (closed.some((tab) => tab.id === list.active)) props.old.shown();
        void act('tabs.closeMany', many);
    };
    // What can be done to a tab now, by name, for its menu and, for the active tab, the palette.
    type Action = { name: string; label: string; run: () => void };
    const actionsOf = (tab: Tab): Action[] => {
        const list = view();
        const others: Many = { which: 'others', of: tab.id };
        const right: Many = { which: 'right', of: tab.id };
        const all: Many = { which: 'all' };
        const closes = (many: Many) => list !== undefined && closing(list, many).length > 0;
        const actions: (Action | false)[] = [
            {
                name: 'pin',
                label: tab.pinned ? t('Unpin tab') : t('Pin tab'),
                run: () => void act('tabs.pin', { id: tab.id, pinned: !tab.pinned }),
            },
            tab.page !== null && {
                name: 'another',
                label: t('Open another tab of this page'),
                run: () => {
                    props.old.shown();
                    void act('tabs.openPage', { page: tab.page, from: tab.id, new: true });
                },
            },
            { name: 'close', label: t('Close tab'), run: () => close(tab) },
            closes(others) && { name: 'closeOthers', label: t('Close other tabs'), run: () => closeMany(others) },
            closes(right) && { name: 'closeRight', label: t('Close tabs to the right'), run: () => closeMany(right) },
            closes(all) && { name: 'closeAll', label: t('Close all tabs'), run: () => closeMany(all) },
        ];
        return actions.filter((action) => action !== false);
    };
    const openMenu = (event: MouseEvent, tab: Tab) => {
        event.preventDefault();
        const { clientX: x, clientY: y } = event;
        const anchor = { getBoundingClientRect: () => ({ left: x, top: y, right: x, bottom: y }) };
        const category = t('Tabs');
        props.menu(
            anchor,
            actionsOf(tab).map(({ name, label, run }) => ({ id: `tab.menu.${name}`, label, category, run })),
        );
    };
    const activeAction = (name: string) => {
        const list = view();
        const tab = list?.tabs.find((each) => each.id === list.active);
        return tab ? actionsOf(tab).find((action) => action.name === name) : undefined;
    };
    const paletteAction = (name: string, label: string): Command => ({
        id: `tab.${name}`,
        label,
        category: t('Tabs'),
        when: () => activeAction(name) !== undefined,
        run: () => activeAction(name)?.run(),
    });
    const newTab = () => {
        props.old.shown();
        void act('tabs.new', {});
    };
    const newTabButton = () => (
        <button
            type="button"
            class="tab-strip-new fa-solid fa-plus"
            title={t('New tab')}
            aria-label={t('New tab')}
            onClick={newTab}
        />
    );
    onCleanup(
        commands.register([
            {
                id: 'tab.new',
                label: t('New tab'),
                category: t('Tabs'),
                keys: ['alt+n'],
                run: newTab,
            },
            paletteAction('pin', t('Pin or unpin tab')),
            paletteAction('another', t('Open another tab of this page')),
            paletteAction('close', t('Close tab')),
            paletteAction('closeOthers', t('Close other tabs')),
            paletteAction('closeRight', t('Close tabs to the right')),
            paletteAction('closeAll', t('Close all tabs')),
        ]),
    );
    const closeButton = (tab: Tab) => (
        <button
            type="button"
            class="tab-strip-close fa-solid fa-xmark"
            title={t('Close tab')}
            aria-label={t('Close tab')}
            onClick={(event) => {
                event.stopPropagation();
                close(tab);
            }}
        />
    );
    // A chat tab in a chat shows its character's or group's image in place of its icon.
    const label = (tab: Tab) => (
        <>
            <Show
                when={tab.kind === 'chat' && tab.title}
                fallback={<i class={['tab-strip-icon fa-solid', icon(tab)]} aria-hidden="true" />}
            >
                {(chat) => (
                    <AvatarImage
                        avatar={chat().avatar}
                        animated={props.animated()}
                        title=""
                        class="tab-strip-icon tab-strip-avatar"
                    />
                )}
            </Show>
            <span class="tab-strip-title">{title(tab)}</span>
            <Show when={tab.pinned}>
                <i class="tab-strip-pin fa-solid fa-thumbtack" title={t('Pinned')} aria-label={t('Pinned')} />
            </Show>
        </>
    );

    return (
        <Show when={view()}>
            {(list) => (
                <>
                    <div class="tab-strip" role="tablist" aria-label={t('Tabs')}>
                        <For each={list().tabs}>
                            {(tab, index) => (
                                <div
                                    role="tab"
                                    class={['tab-strip-tab', { active: tab.id === list().active }]}
                                    aria-selected={tab.id === list().active ? 'true' : 'false'}
                                    tabindex={tab.id === list().active ? '0' : '-1'}
                                    title={title(tab)}
                                    aria-label={title(tab)}
                                    data-tab={tab.id}
                                    draggable="true"
                                    onClick={() => activate(list(), tab)}
                                    onAuxClick={(event) => {
                                        if (event.button === 1) close(tab);
                                    }}
                                    onContextMenu={(event) => openMenu(event, tab)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault();
                                            activate(list(), tab);
                                        }
                                    }}
                                    onDragStart={(event) => {
                                        setDragged(tab.id);
                                        event.dataTransfer?.setData('text/plain', tab.id);
                                    }}
                                    onDragEnd={() => setDragged(null)}
                                    onDragOver={(event) => {
                                        if (dragged() !== null) event.preventDefault();
                                    }}
                                    onDrop={(event) => {
                                        const id = dragged();
                                        setDragged(null);
                                        if (id === null || id === tab.id) return;
                                        event.preventDefault();
                                        void act('tabs.move', { id, to: index() });
                                    }}
                                >
                                    {label(tab)}
                                    {closeButton(tab)}
                                </div>
                            )}
                        </For>
                        {newTabButton()}
                    </div>
                    <div class="tab-list-header">
                        <Show when={list().tabs.find((tab) => tab.id === list().active)}>
                            {(active) => (
                                <button
                                    type="button"
                                    class="tab-list-toggle"
                                    aria-expanded={list().listOpen ? 'true' : 'false'}
                                    aria-controls="tab_list"
                                    title={t('Tabs')}
                                    onClick={() => void act('tabs.showList', { open: !list().listOpen })}
                                >
                                    {label(active())}
                                    <span class="tab-list-count" aria-label={t('Tabs')}>
                                        {list().tabs.length}
                                    </span>
                                    <i
                                        class={['fa-solid', list().listOpen ? 'fa-chevron-up' : 'fa-chevron-down']}
                                        aria-hidden="true"
                                    />
                                </button>
                            )}
                        </Show>
                        {newTabButton()}
                        <Show when={list().listOpen}>
                            <ul id="tab_list" class="tab-list" role="listbox" aria-label={t('Tabs')}>
                                <For each={list().tabs}>
                                    {(tab) => (
                                        <li
                                            role="option"
                                            class={['tab-list-item', { active: tab.id === list().active }]}
                                            aria-selected={tab.id === list().active ? 'true' : 'false'}
                                            data-tab={tab.id}
                                            onClick={() => activate(list(), tab)}
                                            onContextMenu={(event) => openMenu(event, tab)}
                                        >
                                            {label(tab)}
                                            {closeButton(tab)}
                                        </li>
                                    )}
                                </For>
                            </ul>
                        </Show>
                    </div>
                </>
            )}
        </Show>
    );
}
