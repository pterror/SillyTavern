import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { Portal } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import type { PageWindow } from '@st/page/client';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import type { Area, ListView, NodeView, Side, Tab } from '../protocol.ts';
import type { PageOpener } from './compat.ts';
import { SIDES } from './model.ts';
import type { TabsModel } from './model.ts';
import { PageTabs } from './PageTabs.tsx';
import { TabList, TabStrip, groupActive } from './TabStrip.tsx';

// Below this width (px) one group is drawn at a time, as `tabs.css`'s narrow rules say.
const NARROW = '(max-width: 1000px)';

type Props = {
    model: TabsModel;
    animated: () => boolean;
    menu: (anchor: Anchor, commands: readonly Command[]) => void;
    pages: Record<string, () => JSX.Element>;
    window: PageWindow;
    openPage: PageOpener;
    // What a group showing an empty tab, or none, shows.
    launcher: () => JSX.Element;
    // The old chat's body, which only the chat tab shows, and where it is kept while there is no chat tab.
    chat: HTMLElement;
    chatHome: HTMLElement;
    // Where each side area is drawn.
    sides: Record<Side, HTMLElement>;
    // Given each side area's size as `--layout<Side>` (px; 0 while it isn't drawn).
    root: HTMLElement;
    // Given the tabs in sight, again as the tabs change: each drawn group's shown tab, at narrow widths the active one.
    inSight: (tabs: readonly Tab[]) => void;
};

// The window's areas: the main area's groups here, each side area's in its own element, and a group's strip over the
// body of the tab it shows. At narrow widths, the tab list over the body of the window's active tab.
export function Layout(props: Props) {
    const view = props.model.view;
    const media = window.matchMedia(NARROW);
    const [narrow, setNarrow] = createSignal(media.matches);
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    onCleanup(() => media.removeEventListener('change', changed));

    // Each group's body by its id; at narrow widths, the one body drawn, by `NARROW_SLOT`.
    const [slots, setSlots] = createSignal<ReadonlyMap<string, HTMLElement>>(new Map());
    const register = (id: string, element: HTMLElement) => {
        onSettled(() => {
            setSlots((before) => new Map(before).set(id, element));
        });
        onCleanup(() =>
            setSlots((before) => {
                if (before.get(id) !== element) return before;
                const after = new Map(before);
                after.delete(id);
                return after;
            }),
        );
    };
    const slotOf = (tab: Tab) => slots().get(narrow() ? NARROW_SLOT : tab.group);
    const visible = (tab: Tab) => {
        const list = view();
        if (!list) return false;
        return narrow() ? tab.id === list.active : tab.id === groupActive(list, tab.group);
    };

    createEffect(
        () => {
            const tab = view()?.tabs.find((each) => each.kind === 'chat');
            return { slot: tab ? slotOf(tab) : undefined, shown: tab !== undefined && visible(tab) };
        },
        ({ slot, shown }) => {
            // Moved only when it changes places: appending removes it first, and the browser then sends no
            // `mouseout` to what was under the pointer in it, so a hover over the chat would never end.
            const place = slot ?? props.chatHome;
            if (props.chat.parentElement !== place) place.append(props.chat);
            props.chat.hidden = !shown;
        },
    );
    createEffect(
        () => view()?.tabs.filter((tab) => visible(tab) && slotOf(tab) !== undefined) ?? [],
        (tabs) => props.inSight(tabs),
    );
    // The tab as the list has it now: a body's `tab` is the one it was drawn for.
    const typed = (tab: Tab) => {
        const now = view()?.tabs.find((each) => each.id === tab.id);
        if (now) props.model.keep(now);
    };
    const chatTyped = () => {
        const tab = view()?.tabs.find((each) => each.kind === 'chat');
        if (tab) props.model.keep(tab);
    };
    props.chat.addEventListener('input', chatTyped);
    onCleanup(() => props.chat.removeEventListener('input', chatTyped));
    createEffect(
        () => {
            const list = view();
            return Object.fromEntries(
                SIDES.map((side) => [
                    side,
                    !narrow() && list?.shown[side] === true && list.areas[side] !== null ? list.size[side] : 0,
                ]),
            ) as Record<Side, number>;
        },
        (sizes) => {
            for (const side of SIDES) props.root.style.setProperty(`--layout${capitalized(side)}`, `${sizes[side]}px`);
        },
    );

    const common = { model: props.model, animated: props.animated, menu: props.menu };
    // Input in a group the user isn't in shows its tab, which makes it the group they are in.
    const focusGroup = (list: ListView, group: string) => {
        const active = groupActive(list, group);
        if (list.focus !== group && active !== null) void props.model.act('tabs.activate', { id: active });
    };
    const Body = (body: { list: ListView; slot: string; shows: string | null }) => {
        const shown = () => body.list.tabs.find((tab) => tab.id === body.shows) ?? null;
        return (
            <div class="layout-body" ref={(element: HTMLDivElement) => register(body.slot, element)}>
                <Show when={(shown()?.kind ?? 'new') === 'new'}>
                    <div class="layout-launcher">{props.launcher()}</div>
                </Show>
            </div>
        );
    };
    const Group = (group: { list: ListView; node: Extract<NodeView, { type: 'group' }> }) => (
        <div
            class={['layout-group', { focused: group.list.focus === group.node.id }]}
            data-group={group.node.id}
            onPointerDown={() => focusGroup(group.list, group.node.id)}
        >
            <TabStrip {...common} list={group.list} group={group.node.id} />
            <Body list={group.list} slot={group.node.id} shows={group.node.active} />
        </div>
    );
    const Tree = (tree: { list: ListView; node: NodeView; area: Area; path: number[] }): JSX.Element => (
        <Show
            when={tree.node.type === 'group' ? tree.node : null}
            fallback={
                <Split
                    list={tree.list}
                    node={tree.node as Extract<NodeView, { type: 'split' }>}
                    area={tree.area}
                    path={tree.path}
                />
            }
        >
            {(node) => <Group list={tree.list} node={node()} />}
        </Show>
    );
    // A split's children with a handle between each two, which resizes them: drawn as it is dragged, kept once let go.
    const Split = (split: {
        list: ListView;
        node: Extract<NodeView, { type: 'split' }>;
        area: Area;
        path: number[];
    }) => {
        const [dragging, setDragging] = createSignal<number[] | null>(null);
        const sizes = () => dragging() ?? split.node.sizes;
        let element: HTMLDivElement | undefined;
        const drag = (event: PointerEvent, at: number) => {
            event.preventDefault();
            const row = split.node.dir === 'row';
            const whole = (row ? element?.clientWidth : element?.clientHeight) ?? 0;
            const start = row ? event.clientX : event.clientY;
            const from = [...split.node.sizes];
            const pair = from[at - 1]! + from[at]!;
            const handle = event.currentTarget as HTMLElement;
            handle.setPointerCapture(event.pointerId);
            const moved = (move: PointerEvent) => {
                const delta = ((row ? move.clientX : move.clientY) - start) / Math.max(whole, 1);
                const before = Math.min(pair - 0.05, Math.max(0.05, from[at - 1]! + delta));
                const next = [...from];
                next[at - 1] = before;
                next[at] = pair - before;
                setDragging(next);
            };
            const done = () => {
                handle.removeEventListener('pointermove', moved);
                const next = dragging();
                if (next) void props.model.act('tabs.resize', { area: split.area, path: split.path, sizes: next });
                setDragging(null);
            };
            handle.addEventListener('pointermove', moved);
            handle.addEventListener('pointerup', done, { once: true });
            handle.addEventListener('pointercancel', done, { once: true });
        };
        return (
            <div class={['layout-split', split.node.dir]} ref={(each: HTMLDivElement) => (element = each)}>
                <For each={split.node.children}>
                    {(child, index) => (
                        <>
                            <Show when={index() > 0}>
                                <div
                                    class="layout-splitter"
                                    role="separator"
                                    aria-orientation={split.node.dir === 'row' ? 'vertical' : 'horizontal'}
                                    onPointerDown={(event) => drag(event, index())}
                                />
                            </Show>
                            <div class="layout-cell" style={{ flex: `${sizes()[index()] ?? 1} 1 0` }}>
                                <Tree
                                    list={split.list}
                                    node={child}
                                    area={split.area}
                                    path={[...split.path, index()]}
                                />
                            </div>
                        </>
                    )}
                </For>
            </div>
        );
    };
    // A side area: its groups, and a handle on its edge toward the main area that resizes it.
    const SideArea = (area: { list: ListView; side: Side; node: NodeView }) => {
        const drag = (event: PointerEvent) => {
            event.preventDefault();
            const handle = event.currentTarget as HTMLElement;
            handle.setPointerCapture(event.pointerId);
            const start = area.side === 'bottom' ? event.clientY : event.clientX;
            const from = area.list.size[area.side];
            const sign = area.side === 'left' ? 1 : -1;
            const variable = `--layout${capitalized(area.side)}`;
            let size = from;
            const moved = (move: PointerEvent) => {
                size = Math.max(160, from + sign * ((area.side === 'bottom' ? move.clientY : move.clientX) - start));
                props.root.style.setProperty(variable, `${size}px`);
            };
            const done = () => {
                handle.removeEventListener('pointermove', moved);
                void props.model.act('tabs.sizeArea', { area: area.side, size });
            };
            handle.addEventListener('pointermove', moved);
            handle.addEventListener('pointerup', done, { once: true });
            handle.addEventListener('pointercancel', done, { once: true });
        };
        return (
            <div class="layout-side-area" data-side={area.side}>
                <div
                    class="layout-side-handle"
                    role="separator"
                    aria-orientation={area.side === 'bottom' ? 'horizontal' : 'vertical'}
                    onPointerDown={drag}
                />
                <Tree list={area.list} node={area.node} area={area.side} path={[]} />
            </div>
        );
    };

    return (
        <Show when={view()}>
            {(list) => (
                <>
                    <Show
                        when={!narrow()}
                        fallback={
                            <>
                                <TabList {...common} list={list()} />
                                <Body list={list()} slot={NARROW_SLOT} shows={list().active} />
                            </>
                        }
                    >
                        <Tree list={list()} node={list().areas.main} area="main" path={[]} />
                        <For each={SIDES}>
                            {(side) => (
                                <Show when={list().shown[side] ? list().areas[side] : null}>
                                    {(node) => (
                                        <Portal mount={props.sides[side]}>
                                            <SideArea list={list()} side={side} node={node()} />
                                        </Portal>
                                    )}
                                </Show>
                            )}
                        </For>
                    </Show>
                    <PageTabs
                        tabs={() => list().tabs}
                        pages={props.pages}
                        window={props.window}
                        openPage={props.openPage}
                        slot={slotOf}
                        visible={visible}
                        typed={typed}
                    />
                </>
            )}
        </Show>
    );
}

// The slot of the one body drawn at narrow widths; no group's id, which are UUIDs.
const NARROW_SLOT = 'narrow';

const capitalized = (name: string) => `${name[0]!.toUpperCase()}${name.slice(1)}`;
