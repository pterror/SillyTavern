import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Client, PageWindow } from '@st/page/client';
import type { Axis, GridView, GroupView, ListView, Tab } from '../protocol.ts';
import type { PageOpener } from './compat.ts';
import { groupOf, shownGroups, shownLayout, topEndGroup } from './model.ts';
import type { TabsModel } from './model.ts';
import { PageTabs } from './PageTabs.tsx';
import { TabStrip } from './TabStrip.tsx';

// Below this width (px) only the focused group renders; must match the narrow rules in `tabs.css`.
const NARROW = '(max-width: 1000px)';
// Least track share a drag leaves; the server floors at the same.
const LEAST_SHARE = 0.05;

type Props = {
    model: TabsModel;
    animated: () => boolean;
    pages: Record<string, () => JSX.Element>;
    window: PageWindow;
    openPage: PageOpener;
    // Called once with each page or chat tab's element, in the tab's owner.
    drawn?: ((element: HTMLElement, client: Client) => void) | undefined;
    // Rendered by a group whose active tab is empty, or that has none; `from`: that empty tab, or null.
    launcher: (from: () => string | null) => JSX.Element;
    // Draws a chat tab's body.
    chat: () => JSX.Element;
    // Called with the visible tabs whenever they change: each drawn group's active tab.
    inSight: (tabs: readonly Tab[]) => void;
    // Held at the far end of the strip in the window's top right corner (the palette's field).
    corner?: HTMLElement | undefined;
};

// Root's strip over its active tab: a layout tab's grid of groups, or a content tab's body. Each group is a strip over
// its active tab's body. At narrow widths: only the focused group.
export function Layout(props: Props) {
    const view = props.model.view;
    const media = window.matchMedia(NARROW);
    const [narrow, setNarrow] = createSignal(media.matches);
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    onCleanup(() => media.removeEventListener('change', changed));

    // Group bodies by group id.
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
    const slotOf = (tab: Tab) => slots().get(tab.group);
    const drawn = (list: ListView): GroupView[] => {
        if (!narrow()) return shownGroups(list);
        const focused = groupOf(list, list.focus);
        return focused ? [{ ...focused, collapsed: false }] : [];
    };
    const visible = (tab: Tab) => {
        const list = view();
        return list !== undefined && drawn(list).some((group) => !group.collapsed && group.active === tab.id);
    };

    createEffect(
        () => view()?.tabs.filter((tab) => visible(tab) && slotOf(tab) !== undefined) ?? [],
        (tabs) => props.inSight(tabs),
    );
    // Look up the current tab: a body's `tab` is the one it was rendered with and may be stale.
    const typed = (tab: Tab) => {
        const now = view()?.tabs.find((each) => each.id === tab.id);
        if (now) props.model.keep(now);
    };

    const common = { model: props.model, animated: props.animated };
    // A top strip holding only one layout tab shows nothing to choose, so it isn't drawn.
    const soleLayout = (list: ListView) => {
        const [only, ...rest] = list.root.tabs;
        return rest.length === 0 && list.tabs.find((tab) => tab.id === only)?.layout != null;
    };
    // The group whose strip holds `corner`: the one drawn in the window's top right corner. Null where no strip is
    // drawn, and `corner` gets a row of its own.
    const cornerGroup = (list: ListView): string | null => {
        if (narrow()) return drawn(list)[0]?.id ?? null;
        if (!soleLayout(list)) return list.root.id;
        const layout = shownLayout(list);
        return layout ? (topEndGroup(layout.layout!.grid)?.id ?? null) : null;
    };
    const cornerIn = (list: ListView, group: string) => (cornerGroup(list) === group ? props.corner : undefined);
    // Pointer input in an unfocused group activates its tab, focusing the group.
    const focusGroup = (list: ListView, group: GroupView) => {
        if (list.focus !== group.id && group.active !== null)
            void props.model.act('tabs.activate', { id: group.active });
    };
    const Body = (body: { list: ListView; group: GroupView }) => {
        const shown = () => body.list.tabs.find((tab) => tab.id === body.group.active) ?? null;
        return (
            <div class="layout-body" ref={(element: HTMLDivElement) => register(body.group.id, element)}>
                <Show when={(shown()?.kind ?? 'new') === 'new'}>
                    <div class="layout-launcher">{props.launcher(() => shown()?.id ?? null)}</div>
                </Show>
            </div>
        );
    };
    // A collapsed group draws a stand-in that restores it.
    const Group = (group: { list: ListView; node: GroupView }) => {
        const body = (<Body list={group.list} group={group.node} />) as HTMLElement;
        return (
            <Show
                when={!group.node.collapsed}
                fallback={
                    <button
                        type="button"
                        class="layout-collapsed"
                        data-group={group.node.id}
                        title={props.model.t('Restore group')}
                        aria-label={props.model.t('Restore group')}
                        onClick={() => props.model.collapse(group.node.id, false)}
                    >
                        <i class="fa-solid fa-window-restore" aria-hidden="true" />
                        <span>{group.node.tabs.length}</span>
                    </button>
                }
            >
                <div
                    class={['layout-group', { focused: group.list.focus === group.node.id }]}
                    data-group={group.node.id}
                    onPointerDown={() => focusGroup(group.list, group.node)}
                >
                    <TabStrip
                        {...common}
                        list={group.list}
                        group={group.node.id}
                        focused={group.list.focus === group.node.id}
                        body={body}
                        corner={cornerIn(group.list, group.node.id)}
                    />
                </div>
            </Show>
        );
    };
    // A track whose every cell is a collapsed group sizes to its stand-in.
    const template = (grid: GridView, axis: Axis, sizes: readonly number[]) =>
        sizes
            .map((size, track) => {
                const over = grid.cells.filter((cell) => {
                    const [start, span] = axis === 'cols' ? [cell.col, cell.colSpan] : [cell.row, cell.rowSpan];
                    return start <= track && track < start + span;
                });
                const folded = over.every((cell) => cell.node.type === 'group' && cell.node.collapsed);
                return folded ? 'auto' : `minmax(0, ${size}fr)`;
            })
            .join(' ');
    // Cells on CSS grid tracks. Each cell not on the far edge has a handle on its right and bottom edges, moving the
    // line there: sizes update locally while dragging and are sent on release.
    const Grid = (grid: { list: ListView; layout: string; node: GridView; path: number[] }): JSX.Element => {
        const [dragging, setDragging] = createSignal<{ axis: Axis; sizes: number[] } | null>(null);
        const sizes = (axis: Axis) => {
            const drag = dragging();
            return drag?.axis === axis ? drag.sizes : grid.node[axis];
        };
        let element: HTMLDivElement | undefined;
        const drag = (event: PointerEvent, axis: Axis, line: number) => {
            event.preventDefault();
            event.stopPropagation();
            const cols = axis === 'cols';
            const whole = (cols ? element?.clientWidth : element?.clientHeight) ?? 0;
            const start = cols ? event.clientX : event.clientY;
            const from = [...grid.node[axis]];
            const pair = from[line - 1]! + from[line]!;
            const handle = event.currentTarget as HTMLElement;
            handle.setPointerCapture(event.pointerId);
            const moved = (move: PointerEvent) => {
                const delta = ((cols ? move.clientX : move.clientY) - start) / Math.max(whole, 1);
                const before = Math.min(pair - LEAST_SHARE, Math.max(LEAST_SHARE, from[line - 1]! + delta));
                const next = [...from];
                next[line - 1] = before;
                next[line] = pair - before;
                setDragging({ axis, sizes: next });
            };
            const done = () => {
                handle.removeEventListener('pointermove', moved);
                const next = dragging();
                if (next) {
                    void props.model.act('tabs.resize', {
                        layout: grid.layout,
                        path: grid.path,
                        axis,
                        sizes: next.sizes,
                    });
                }
                setDragging(null);
            };
            handle.addEventListener('pointermove', moved);
            handle.addEventListener('pointerup', done, { once: true });
            handle.addEventListener('pointercancel', done, { once: true });
        };
        return (
            <div
                class={grid.node.cells.length > 1 ? 'layout-grid several' : 'layout-grid'}
                ref={(each: HTMLDivElement) => (element = each)}
                style={{
                    'grid-template-columns': template(grid.node, 'cols', sizes('cols')),
                    'grid-template-rows': template(grid.node, 'rows', sizes('rows')),
                }}
            >
                <For each={grid.node.cells}>
                    {(cell, index) => (
                        <div
                            class="layout-cell"
                            style={{
                                'grid-column': `${cell.col + 1} / span ${cell.colSpan}`,
                                'grid-row': `${cell.row + 1} / span ${cell.rowSpan}`,
                            }}
                        >
                            <Show
                                when={cell.node.type === 'group' ? cell.node : null}
                                fallback={
                                    <Grid
                                        list={grid.list}
                                        layout={grid.layout}
                                        node={cell.node as GridView}
                                        path={[...grid.path, index()]}
                                    />
                                }
                            >
                                {(node) => <Group list={grid.list} node={node()} />}
                            </Show>
                            <Show when={cell.col + cell.colSpan < grid.node.cols.length}>
                                <div
                                    class="layout-handle cols"
                                    role="separator"
                                    aria-orientation="vertical"
                                    onPointerDown={(event) => drag(event, 'cols', cell.col + cell.colSpan)}
                                />
                            </Show>
                            <Show when={cell.row + cell.rowSpan < grid.node.rows.length}>
                                <div
                                    class="layout-handle rows"
                                    role="separator"
                                    aria-orientation="horizontal"
                                    onPointerDown={(event) => drag(event, 'rows', cell.row + cell.rowSpan)}
                                />
                            </Show>
                        </div>
                    )}
                </For>
            </div>
        );
    };
    const RootBody = (root: { list: ListView }) => (
        <Show
            when={shownLayout(root.list)}
            fallback={
                <div class="layout-group" data-group={root.list.root.id}>
                    <Body list={root.list} group={root.list.root} />
                </div>
            }
        >
            {(layout) => <Grid list={root.list} layout={layout().id} node={layout().layout!.grid} path={[]} />}
        </Show>
    );
    // Root's strip shows the window's layout tab or content tab: it is always the strip of the tab input goes to.
    const RootStrip = (root: { list: ListView }) => {
        const body = (
            <div class="layout-root">
                <RootBody list={root.list} />
            </div>
        ) as HTMLElement;
        return (
            <TabStrip
                {...common}
                list={root.list}
                group={root.list.root.id}
                focused
                body={body}
                corner={cornerIn(root.list, root.list.root.id)}
            />
        );
    };
    const Root = (root: { list: ListView }) => (
        <Show when={!soleLayout(root.list)} fallback={<RootBody list={root.list} />}>
            <RootStrip list={root.list} />
        </Show>
    );

    return (
        <Show when={view()}>
            {(list) => (
                <>
                    <Show when={cornerGroup(list()) === null ? props.corner : undefined}>
                        {(corner) => <div class="layout-corner" ref={(row: HTMLDivElement) => row.append(corner())} />}
                    </Show>
                    <Show
                        when={!narrow()}
                        fallback={
                            <Show when={drawn(list())[0]}>{(group) => <Group list={list()} node={group()} />}</Show>
                        }
                    >
                        <Root list={list()} />
                    </Show>
                    <PageTabs
                        tabs={() => list().tabs}
                        pages={props.pages}
                        chat={props.chat}
                        window={props.window}
                        openPage={props.openPage}
                        slot={slotOf}
                        visible={visible}
                        typed={typed}
                        drawn={props.drawn}
                    />
                </>
            )}
        </Show>
    );
}
