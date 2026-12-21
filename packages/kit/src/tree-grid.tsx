import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Tree } from '@pterror/interact-solid/2/tree';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { Popover, anchorOf } from './popover.tsx';
import { TextView, useTextString } from './text.tsx';
import { component, drawChild } from './view.ts';
import type { MenuAction, TreeGridProps, TreeRow } from './api.ts';

type Change = { wait: (until: PromiseLike<unknown>) => void };

const ITEM = 'item';
const ACTIONS = 'actions';
const MORE = text`More`;
// A row's height in CSS pixels: a title line and a line of text under it.
const ROW_HEIGHT = 64;

/**
 * Rows in interact's treegrid: a cell drawing the row, and an actions cell after it when the grid has actions, which
 * opens them in a popover of buttons against it (interact has no menu of its own to anchor there). interact's Enter
 * on a branch's row opens or closes it, and a press on a row selects it; here both open the row, as the APG's default
 * action, so the grid holds no selection and takes Enter on a row and presses itself.
 */
export function TreeGrid(props: TreeGridProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const [open, setOpen] = createSignal<string | null>(null);
    const actionCells = new Map<string, HTMLElement>();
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
    const columns = stable(() => (props.actions === undefined ? [ITEM] : [ITEM, ACTIONS]));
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
    const openRow = (id: string, aside: boolean) => {
        if (control.busy() || !rows().has(id)) return;
        run(props.onOpen(id, aside));
    };
    const showActions = (id: string) => {
        if (props.actions !== undefined) setOpen(id);
    };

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
            if (at.column === ACTIONS) showActions(at.id);
            else openRow(at.id, event.ctrlKey || event.metaKey || event.button === 1);
        };
        element.addEventListener('click', pressed);
        element.addEventListener('auxclick', (event) => {
            if (event.button === 1) pressed(event);
        });
        element.addEventListener(
            'keydown',
            (event) => {
                if (event.key !== 'Enter' || !(event.target instanceof Element)) return;
                // Focus stays on the grid; the row or cell it is on is its active descendant.
                const active = event.target.getAttribute('aria-activedescendant');
                const on = active === null ? null : element.ownerDocument.getElementById(active);
                if (on?.getAttribute('role') !== 'row') return;
                const id = on.querySelector(`[data-tree-cell=${ITEM}]`)?.getAttribute('data-item');
                if (id === null || id === undefined) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                openRow(id, event.ctrlKey || event.metaKey);
            },
            true,
        );
    };

    const opened = createMemo(() => {
        const id = open();
        return id === null || props.actions === undefined ? null : { id, actions: props.actions(id) };
    });
    const choose = (action: Extract<MenuAction, { onPress: unknown }>) => {
        setOpen(null);
        return action.onPress();
    };
    const Actions = component((p: { actions: readonly MenuAction[] }) => (
        <div data-part="item-actions">
            <For each={p.actions}>
                {(action) =>
                    'command' in action ? (
                        <Button command={action.command} />
                    ) : (
                        <Button
                            label={action.label}
                            icon={action.icon}
                            tone={action.tone}
                            disabled={action.disabled}
                            onPress={() => choose(action)}
                        />
                    )
                }
            </For>
        </div>
    ));

    const Cell = (p: { id: string; column: string }) => {
        count(p.id, 1);
        let mine: HTMLElement | undefined;
        onCleanup(() => {
            count(p.id, -1);
            if (mine !== undefined && actionCells.get(p.id) === mine) actionCells.delete(p.id);
        });
        return (
            <Show
                when={p.column === ACTIONS}
                fallback={<Show when={rowOf(p.id)}>{(row) => <RowView id={p.id} row={row()} />}</Show>}
            >
                <span
                    data-tree-cell={ACTIONS}
                    data-item={p.id}
                    ref={(element: HTMLElement) => {
                        mine = element;
                        actionCells.set(p.id, element);
                    }}
                >
                    <Icon name="more" />
                    <span data-part="label" data-hidden="">
                        <TextView text={MORE} />
                    </span>
                </span>
            </Show>
        );
    };

    return (
        <Standalone state={control} kit="tree-grid">
            <div ref={listen} data-part="frame" style={{ '--st-tree-rows': String(shownRows()) }}>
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
                        get columns() {
                            return columns();
                        },
                        get label() {
                            return string(props.label);
                        },
                        selected: [],
                        rowHeight: ROW_HEIGHT,
                        item: (id: string | number, column: string) => <Cell id={String(id)} column={column} />,
                        // A press selects; the grid holds no selection, and the press is its own (`listen`).
                        onSelectedChange: (_next: unknown, change: Change) => {
                            change.wait(Promise.reject(new Error('kept')));
                        },
                        onAction: (effect: { item: string | number; column?: string }) => {
                            if (effect.column === ACTIONS) showActions(String(effect.item));
                            else openRow(String(effect.item), false);
                        },
                        onExpandedChange: held(control, (next: readonly (string | number)[]) => {
                            const now = new Set(next.map(String));
                            const was = new Set(expanded());
                            const flipped = [...now].find((id) => !was.has(id)) ?? [...was].find((id) => !now.has(id));
                            return flipped === undefined ? undefined : props.onExpand?.(flipped, now.has(flipped));
                        }),
                    }}
                />
            </div>
            <Show when={opened()} keyed>
                {(shown) => {
                    const cell = actionCells.get(shown.id);
                    return (
                        <Popover
                            title={rowOf(shown.id)?.title ?? MORE}
                            anchor={cell === undefined ? undefined : anchorOf(cell)}
                            onClose={() => setOpen(null)}
                        >
                            {Actions({ actions: shown.actions })}
                        </Popover>
                    );
                }}
            </Show>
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
