import { For, Show, createSignal } from 'solid-js';
import { AvatarImage } from '@st/page/avatar';
import { useTab, useUi } from '@st/page/context';
import { HOME, VIEW } from '../protocol.ts';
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
// `animated`: whether animated thumbnails are shown, as the animated-thumbnails setting resolves.
export function TabStrip(props: { old: OldPage; pages: Record<string, PageLabel>; animated: () => boolean }) {
    const { t } = useUi();
    const { client } = useTab();
    const view = client.view<ListView>(VIEW);
    const [dragged, setDragged] = createSignal<string | null>(null);

    const act = async (type: string, payload: unknown) => {
        const result = await client.send(type, payload);
        if (!result.ok) props.old.failed(result.error);
    };
    const chatName = (tab: Tab) => tab.title?.name ?? t('New chat');
    const title = (tab: Tab) => {
        if (tab.kind === 'home') return t('Home');
        if (tab.kind === 'chat') return chatName(tab);
        const page = props.pages[tab.page ?? '']?.label ?? tab.page ?? '';
        return [page, tab.subject, tab.bound === null ? null : chatName(tab)]
            .filter((part) => part !== null)
            .join(' · ');
    };
    const icon = (tab: Tab) => {
        if (tab.kind === 'home') return 'fa-house';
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
    const closeButton = (tab: Tab) => (
        <Show when={tab.id !== HOME}>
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
        </Show>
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
                                    class={[
                                        'tab-strip-tab',
                                        { active: tab.id === list().active, home: tab.id === HOME },
                                    ]}
                                    aria-selected={tab.id === list().active ? 'true' : 'false'}
                                    tabindex={tab.id === list().active ? '0' : '-1'}
                                    title={title(tab)}
                                    aria-label={title(tab)}
                                    data-tab={tab.id}
                                    draggable={tab.id === HOME ? 'false' : 'true'}
                                    onClick={() => activate(list(), tab)}
                                    onAuxClick={(event) => {
                                        if (event.button === 1 && tab.id !== HOME) close(tab);
                                    }}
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
                                        if (dragged() !== null && tab.id !== HOME) event.preventDefault();
                                    }}
                                    onDrop={(event) => {
                                        const id = dragged();
                                        setDragged(null);
                                        if (id === null || id === tab.id || tab.id === HOME) return;
                                        event.preventDefault();
                                        void act('tabs.move', { id, to: index() });
                                    }}
                                >
                                    {label(tab)}
                                    {closeButton(tab)}
                                </div>
                            )}
                        </For>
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
