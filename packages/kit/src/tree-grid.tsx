import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Tree } from '@pterror/interact-solid/2/tree';
import { text } from '@st/protocol/text';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { itemMenus } from './item-menus.tsx';
import { TextView, useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import { whereOf } from './where.ts';
import type { TreeGridProps, TreeRow, Where } from './api.ts';

type Change = { wait: (until: PromiseLike<unknown>) => void };

const ITEM = 'item';
const MORE = text`More`;
// A row's height in CSS pixels until it is measured.
const ROW_HEIGHT = 64;

/**
 * Rows in interact's treegrid: a cell drawing the row, and interact's actions cell after it when the grid has actions,
 * a menu button opening the row's actions in interact's menu. Enter on any
 * row opens it (`branchAction` `activate`), as the APG's default action; a press on a row selects it in interact, so
 * the grid holds no selection and takes presses on rows itself.
 */
export function TreeGrid(props: TreeGridProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const rowOf = (id: string): TreeRow | undefined => rows().get(id);
    // Every row given, top-level and children, by id.
    const rows = createMemo(() => {
        const all = new Map<string, TreeRow>();
        const add = (ids: readonly string[]) => {
            for (const id of ids) {
                const row = props.row(id);
                all.set(id, row);
                if (row.children !== undefined) add(row.children);
            }
        };
        add(props.rows);
        return all;
    });
    const stable = <T,>(compute: () => T) =>
        createMemo(compute, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
    const children = stable(() =>
        Object.fromEntries(
            [...rows()].flatMap(([id, row]) => (row.children === undefined ? [] : [[id, row.children]])),
        ),
    );
    const labels = stable(() => Object.fromEntries([...rows()].map(([id, row]) => [id, string(row.title)])));
    const expanded = stable(() => [...(props.expanded ?? [])]);
    const top = stable(() => [...props.rows]);
    // The rows the grid shows now: the top level and the children of the branches open.
    const shownRows = () => {
        const open = new Set(expanded());
        const under = (ids: readonly string[]): number =>
            ids.reduce((sum, id) => {
                const row = rowOf(id);
                return sum + 1 + (row?.children !== undefined && open.has(id) ? under(row.children) : 0);
            }, 0);
        return under(props.rows);
    };

    const run = (until: PromiseLike<unknown> | void) => {
        if (until !== undefined) control.settle(until);
    };
    const openRow = (id: string, where: Where) => {
        if (control.busy() || !rows().has(id)) return;
        run(props.onOpen(id, where));
    };
    const menus = itemMenus(
        () => [...rows().keys()],
        () => props.actions,
        control,
    );

    // How many times each row is drawn now: the window draws only those in view.
    const [drawn, setDrawn] = createSignal<ReadonlyMap<string, number>>(new Map(), { equals: false });
    const count = (id: string, by: number) => {
        queueMicrotask(() =>
            setDrawn((now) => {
                const next = new Map(now);
                const times = (next.get(id) ?? 0) + by;
                if (times > 0) next.set(id, times);
                else next.delete(id);
                return next;
            }),
        );
    };
    createEffect(
        () => {
            const end = props.rows.at(-1);
            const more = props.onLoadMore;
            return end !== undefined && more !== undefined && drawn().has(end) ? more : undefined;
        },
        (more) => {
            more?.();
        },
    );
    createEffect(
        () => [...drawn().keys()].flatMap((id) => rowOf(id)?.onSeen ?? []),
        (seen) => {
            for (const tell of seen) tell();
        },
    );

    const cellAt = (target: EventTarget | null) => {
        const cell = target instanceof Element ? target.closest('[data-tree-cell]') : null;
        const id = cell?.getAttribute('data-item');
        return cell === null || id === null || id === undefined
            ? null
            : { id, column: cell.getAttribute('data-tree-cell') };
    };
    const listen = (element: HTMLElement) => {
        const pressed = (event: MouseEvent) => {
            const at = cellAt(event.target);
            if (at === null) return;
            event.preventDefault();
            openRow(at.id, whereOf(event));
        };
        element.addEventListener('click', pressed);
        element.addEventListener('auxclick', (event) => {
            if (event.button === 1) pressed(event);
        });
    };

    // interact places rows by a height in pixels; style.css says it in lines of the text size in use.
    const [rowHeight, setRowHeight] = createSignal(ROW_HEIGHT);
    const resized = new ResizeObserver((entries) => {
        // 0 while the tab is hidden.
        for (const { target } of entries) setRowHeight((now) => (target as HTMLElement).offsetHeight || now);
    });
    onCleanup(() => {
        resized.disconnect();
    });

    const Cell = (p: { id: string }) => {
        count(p.id, 1);
        onCleanup(() => count(p.id, -1));
        return <Show when={rowOf(p.id)}>{(row) => <RowView id={p.id} row={row()} />}</Show>;
    };

    return (
        <Standalone state={control} kit="tree-grid">
            <div
                ref={listen}
                data-part="frame"
                style={{ '--st-tree-rows': String(shownRows()), '--st-tree-row': `${rowHeight()}px` }}
            >
                <span
                    data-part="row-size"
                    aria-hidden="true"
                    ref={(element: HTMLElement) => {
                        resized.observe(element);
                    }}
                />
                {/* interact takes the height only when it is made. */}
                <Show when={rowHeight()} keyed>
                    {(height) => (
                        <Tree
                            {...{
                                get items() {
                                    return top();
                                },
                                get itemChildren() {
                                    return children();
                                },
                                get itemLabels() {
                                    return labels();
                                },
                                get expanded() {
                                    return expanded();
                                },
                                columns: [ITEM],
                                get actions() {
                                    return props.actions === undefined ? null : string(MORE);
                                },
                                get submenus() {
                                    return menus.submenus();
                                },
                                get menuItemLabels() {
                                    return menus.menuItemLabels();
                                },
                                get disabledMenuItems() {
                                    return menus.disabledMenuItems();
                                },
                                branchAction: 'activate',
                                get label() {
                                    return string(props.label);
                                },
                                selected: [],
                                rowHeight: height,
                                item: (id: string | number) =>
                                    menus.isItem(id) ? <menus.MenuItem id={id} /> : <Cell id={String(id)} />,
                                // A press selects; the grid holds no selection, and the press is its own (`listen`).
                                onSelectedChange: (_next: unknown, change: Change) => {
                                    change.wait(Promise.reject(new Error('kept')));
                                },
                                onAction: (effect: { item: string | number }) => {
                                    openRow(String(effect.item), 'here');
                                },
                                onMenuAction: menus.choose,
                                onExpandedChange: held(control, (next: readonly (string | number)[]) => {
                                    const now = new Set(next.map(String));
                                    const was = new Set(expanded());
                                    const flipped =
                                        [...now].find((id) => !was.has(id)) ?? [...was].find((id) => !now.has(id));
                                    return flipped === undefined
                                        ? undefined
                                        : props.onExpand?.(flipped, now.has(flipped));
                                }),
                            }}
                        />
                    )}
                </Show>
            </div>
        </Standalone>
    );
}

function RowView(props: { id: string; row: TreeRow }): JSX.Element {
    return (
        <span
            data-tree-cell={ITEM}
            data-item={props.id}
            data-current={props.row.current === true ? '' : undefined}
            aria-current={props.row.current === true ? 'true' : undefined}
        >
            <Show when={props.row.picture}>{(picture) => <span data-part="picture">{drawChild(picture())}</span>}</Show>
            <span data-part="body">
                <span data-part="heading">
                    <span data-part="title">
                        <TextView text={props.row.title} />
                    </span>
                    <Show when={props.row.meta}>{(meta) => <span data-part="meta">{drawChild(meta())}</span>}</Show>
                </span>
                <Show when={props.row.text}>
                    {(said) => (
                        <span data-part="text">
                            <TextView text={said()} />
                        </span>
                    )}
                </Show>
            </span>
        </span>
    );
}
