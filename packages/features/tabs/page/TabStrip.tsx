import { For, Show, createSignal } from 'solid-js';
import { AvatarImage } from '@st/page/avatar';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import type { ListView, Tab } from '../protocol.ts';
import { groupActive } from './model.ts';
import type { TabsModel } from './model.ts';

export type { OldPage, PageLabel } from './model.ts';

// `animated`: the resolved animated-thumbnails setting. `menu`: opens a tab's context menu.
type Common = {
    model: TabsModel;
    animated: () => boolean;
    menu: (anchor: Anchor, commands: readonly Command[]) => void;
};

// Id of the dragged tab; module-level so a tab can be dropped on another group's strip.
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

// A chat tab with a title shows its character's or group's avatar instead of an icon.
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

// In root's strip it adds a layout tab.
function NewTabButton(props: { model: TabsModel; group: string; root: boolean }) {
    const label = () => props.model.t(props.root ? 'New layout tab' : 'New tab');
    return (
        <button
            type="button"
            class="tab-strip-new fa-solid fa-plus"
            title={label()}
            aria-label={label()}
            onClick={() => (props.root ? props.model.newLayout() : props.model.newTab(props.group))}
        />
    );
}

// A tab dropped on another tab takes its index; dropped on the strip past the tabs, it goes last.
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
                    const active = () => tab.id === props.list.active || tab.id === props.list.root.active;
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
            <NewTabButton model={props.model} group={props.group} root={props.group === props.list.root.id} />
        </div>
    );
}
