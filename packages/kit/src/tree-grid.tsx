import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Tree } from '@pterror/interact-solid/2/tree';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { Popover, anchorOf } from './popover.tsx';
import { TextView, useTextString } from './text.tsx';
import { component, drawChild } from './view.ts';
import { whereOf } from './where.ts';
import type { MenuAction, TreeGridProps, TreeRow, Where } from './api.ts';

type Change = { wait: (until: PromiseLike<unknown>) => void };

const ITEM = 'item';
const MORE = text`More`;
// A row's height in CSS pixels: a title line and a line of text under it.
const ROW_HEIGHT = 64;

/**
 * Rows in interact's treegrid: a cell drawing the row, and interact's actions cell after it when the grid has actions,
 * which opens them in a popover of buttons against it (interact has no menu of its own to anchor there). Enter on any
 * row opens it (`branchAction` `activate`), as the APG's default action; a press on a row selects it in interact, so
 * the grid holds no selection and takes presses on rows itself.
 */
export function TreeGrid(props: TreeGridProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const [open, setOpen] = createSignal<string | null>(null);
    let frame: HTMLElement | undefined;
    // interact's actions cell of the row drawing `id`, which the row's own cell is in.
    const actionsCellOf = (id: string) =>
        frame
            ?.querySelector(`[data-tree-cell=${ITEM}][data-item="${CSS.escape(id)}"]`)
            ?.closest('[role=row]')
            ?.querySelector<HTMLElement>('[aria-haspopup=menu]') ?? undefined;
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
    // What waits for the press under way to end, while one is: the popover is the browser's light-dismiss one, which
    // the release of the press that opened it would close.
    let pressing: (() => void)[] | null = null;
    const showActions = (id: string) => {
        if (props.actions === undefined) return;
        if (pressing === null) setOpen(id);
        else pressing.push(() => setOpen(id));
    };
    const released = () => {
        const waiting = pressing;
        pressing = null;
        if (waiting !== null && waiting.length > 0) setTimeout(() => waiting.forEach((run) => run()));
    };
    window.addEventListener('pointerup', released);
    window.addEventListener('pointercancel', released);
    onCleanup(() => {
        window.removeEventListener('pointerup', released);
        window.removeEventListener('pointercancel', released);
    });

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
        frame = element;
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
        element.addEventListener('pointerdown', () => (pressing = []), true);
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

    const Cell = (p: { id: string }) => {
        count(p.id, 1);
        onCleanup(() => count(p.id, -1));
        return <Show when={rowOf(p.id)}>{(row) => <RowView id={p.id} row={row()} />}</Show>;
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
                        columns: [ITEM],
                        get actions() {
                            return props.actions === undefined ? null : string(MORE);
                        },
                        get actionsOpen() {
                            return open();
                        },
                        branchAction: 'activate',
                        get label() {
                            return string(props.label);
                        },
                        selected: [],
                        rowHeight: ROW_HEIGHT,
                        item: (id: string | number) => <Cell id={String(id)} />,
                        // A press selects; the grid holds no selection, and the press is its own (`listen`).
                        onSelectedChange: (_next: unknown, change: Change) => {
                            change.wait(Promise.reject(new Error('kept')));
                        },
                        onAction: (effect: { item: string | number }) => {
                            openRow(String(effect.item), 'here');
                        },
                        onActions: (effect: { item: string | number }) => {
                            showActions(String(effect.item));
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
                    const cell = actionsCellOf(shown.id);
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
