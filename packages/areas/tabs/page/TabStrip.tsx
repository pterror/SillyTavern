import { For, Show, createSignal } from 'solid-js';
import { AvatarImage } from '@st/page/avatar';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import type { Area, ListView, Tab } from '../protocol.ts';
import type { TabsModel } from './model.ts';

export type { OldPage, PageLabel } from './model.ts';

// `animated`: whether animated thumbnails are shown, as the animated-thumbnails setting resolves. `menu` opens a tab's
// right-click menu.
type Common = {
    model: TabsModel;
    animated: () => boolean;
    menu: (anchor: Anchor, commands: readonly Command[]) => void;
};

// The id of the tab being dragged, shared by every strip so a tab can be dropped on another group's.
const [dragged, setDragged] = createSignal<string | null>(null);

function openMenu(props: Common, event: MouseEvent, tab: Tab) {
    event.preventDefault();
    const { clientX: x, clientY: y } = event;
    const anchor = { getBoundingClientRect: () => ({ left: x, top: y, right: x, bottom: y }) };
    const category = props.model.t('Tabs');
    props.menu(
        anchor,
        props.model.actionsOf(tab).map(({ name, label, run }) => ({ id: `tab.menu.${name}`, label, category, run })),
    );
}

function CloseButton(props: { model: TabsModel; tab: Tab }) {
    return (
        <button
            type="button"
            class="tab-strip-close fa-solid fa-xmark"
            title={props.model.t('Close tab')}
            aria-label={props.model.t('Close tab')}
            onClick={(event) => {
                event.stopPropagation();
                props.model.close(props.tab);
            }}
        />
    );
}

// A chat tab in a chat shows its character's or group's image in place of its icon.
function Label(props: Common & { tab: Tab }) {
    return (
        <>
            <Show
                when={props.tab.kind === 'chat' && props.tab.title}
                fallback={<i class={['tab-strip-icon fa-solid', props.model.icon(props.tab)]} aria-hidden="true" />}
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
            <span class="tab-strip-title">{props.model.title(props.tab)}</span>
            <Show when={props.tab.pinned}>
                <i
                    class="tab-strip-pin fa-solid fa-thumbtack"
                    title={props.model.t('Pinned')}
                    aria-label={props.model.t('Pinned')}
                />
            </Show>
        </>
    );
}

function NewTabButton(props: { model: TabsModel; group?: string }) {
    return (
        <button
            type="button"
            class="tab-strip-new fa-solid fa-plus"
            title={props.model.t('New tab')}
            aria-label={props.model.t('New tab')}
            onClick={() => props.model.newTab(props.group)}
        />
    );
}

// A group's tabs, as a strip. A tab dropped on a tab goes to its place; dropped on the strip past its tabs, last.
export function TabStrip(props: Common & { list: ListView; group: string }) {
    const tabs = () => props.model.tabsOf(props.list, props.group);
    const dropAt = (event: DragEvent, to: number) => {
        const id = dragged();
        setDragged(null);
        const tab = props.list.tabs.find((each) => each.id === id);
        if (!tab) return;
        event.preventDefault();
        event.stopPropagation();
        props.model.move(tab, { group: props.group, to });
    };
    return (
        <div
            class="tab-strip"
            role="tablist"
            aria-label={props.model.t('Tabs')}
            data-group={props.group}
            onDragOver={(event) => {
                if (dragged() !== null) event.preventDefault();
            }}
            onDrop={(event) => dropAt(event, tabs().length)}
        >
            <For each={tabs()}>
                {(tab, index) => {
                    const active = () => tab.id === props.list.active;
                    const shown = () => tab.id === groupActive(props.list, props.group);
                    return (
                        <div
                            role="tab"
                            class={['tab-strip-tab', { active: active(), shown: shown(), preview: tab.preview }]}
                            aria-selected={shown() ? 'true' : 'false'}
                            tabindex={shown() ? '0' : '-1'}
                            title={props.model.title(tab)}
                            aria-label={props.model.title(tab)}
                            data-tab={tab.id}
                            draggable="true"
                            onClick={() => props.model.activate(tab)}
                            onDblClick={() => props.model.keep(tab)}
                            onAuxClick={(event) => {
                                if (event.button === 1) props.model.close(tab);
                            }}
                            onContextMenu={(event) => openMenu(props, event, tab)}
                            onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                    event.preventDefault();
                                    props.model.activate(tab);
                                }
                            }}
                            onDragStart={(event) => {
                                setDragged(tab.id);
                                event.dataTransfer?.setData('text/plain', tab.id);
                            }}
                            onDragEnd={() => setDragged(null)}
                            onDrop={(event) => {
                                if (dragged() === tab.id) setDragged(null);
                                else dropAt(event, index());
                            }}
                        >
                            <Label {...props} tab={tab} />
                            <CloseButton model={props.model} tab={tab} />
                        </div>
                    );
                }}
            </For>
            <NewTabButton model={props.model} group={props.group} />
        </div>
    );
}

// The tab a group shows.
export const groupActive = (list: ListView, group: string): string | null => {
    const find = (node: ListView['areas'][Area]): string | null | undefined => {
        if (node === null) return undefined;
        if (node.type === 'group') return node.id === group ? node.active : undefined;
        for (const child of node.children) {
            const found = find(child);
            if (found !== undefined) return found;
        }
        return undefined;
    };
    for (const node of Object.values(list.areas)) {
        const found = find(node);
        if (found !== undefined) return found;
    }
    return null;
};

// At narrow widths (`tabs.css`), where one group is drawn at a time: one button naming the active tab, which opens
// every tab of every area as a list.
export function TabList(props: Common & { list: ListView }) {
    const areaNames: Record<Area, string> = {
        main: props.model.t('Main area'),
        left: props.model.t('Left area'),
        right: props.model.t('Right area'),
        bottom: props.model.t('Bottom area'),
    };
    const areas = () =>
        (['main', 'left', 'right', 'bottom'] as const)
            .map((area) => ({ area, tabs: props.list.tabs.filter((tab) => tab.area === area) }))
            .filter(({ tabs }) => tabs.length > 0);
    return (
        <div class="tab-list-header">
            <Show when={props.model.activeTab(props.list)}>
                {(active) => (
                    <button
                        type="button"
                        class="tab-list-toggle"
                        aria-expanded={props.list.listOpen ? 'true' : 'false'}
                        aria-controls="tab_list"
                        title={props.model.t('Tabs')}
                        onClick={() => void props.model.act('tabs.showList', { open: !props.list.listOpen })}
                    >
                        <Label {...props} tab={active()} />
                        <span class="tab-list-count" aria-label={props.model.t('Tabs')}>
                            {props.list.tabs.length}
                        </span>
                        <i
                            class={['fa-solid', props.list.listOpen ? 'fa-chevron-up' : 'fa-chevron-down']}
                            aria-hidden="true"
                        />
                    </button>
                )}
            </Show>
            <NewTabButton model={props.model} />
            <Show when={props.list.listOpen}>
                <ul id="tab_list" class="tab-list" role="listbox" aria-label={props.model.t('Tabs')}>
                    <For each={areas()}>
                        {({ area, tabs }) => (
                            <>
                                <Show when={areas().length > 1}>
                                    <li class="tab-list-area" role="presentation">
                                        {areaNames[area]}
                                    </li>
                                </Show>
                                <For each={tabs}>
                                    {(tab) => (
                                        <li
                                            role="option"
                                            class={[
                                                'tab-list-item',
                                                { active: tab.id === props.list.active, preview: tab.preview },
                                            ]}
                                            aria-selected={tab.id === props.list.active ? 'true' : 'false'}
                                            data-tab={tab.id}
                                            onClick={() => props.model.activate(tab)}
                                            onDblClick={() => props.model.keep(tab)}
                                            onContextMenu={(event) => openMenu(props, event, tab)}
                                        >
                                            <Label {...props} tab={tab} />
                                            <CloseButton model={props.model} tab={tab} />
                                        </li>
                                    )}
                                </For>
                            </>
                        )}
                    </For>
                </ul>
            </Show>
        </div>
    );
}
