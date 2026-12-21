import { For, Show, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { createGrid } from '@pterror/interact-solid/2/grid';
import type { Headless } from '@pterror/interact-solid/ready';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { anchorOf, Popover } from './popover.tsx';
import { TextView, useTextString } from './text.tsx';
import { component, drawChild } from './view.ts';
import type { MenuAction, PictureGridProps } from './api.ts';

type Part = Parameters<Headless['propsOf']>[0];
type Change = { wait: (until: PromiseLike<unknown>) => void };

const partsIn = (part: Part): readonly Part[] =>
    (part.content as readonly ({ part: Part } | object)[]).flatMap((child) => ('part' in child ? [child.part] : []));

const itemIn = (part: Part): string | undefined => {
    const child = (part.content as readonly ({ item: string | number } | object)[]).find((each) => 'item' in each);
    return child === undefined ? undefined : String(child.item);
};

const MORE = text`More`;
const CLEAR = text`Clear`;
// The column width in CSS pixels until the thumbnail token's width is measured: 8em at the default 16px.
const UNMEASURED = 128;
// How long a touch is held on an item to pick it, in milliseconds, and how far it may move meanwhile, in CSS pixels.
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

// What the selection change interact is about to tell came from: a press (with Ctrl, Cmd or Shift, on the corner
// tick, or ending a long press) or a key (Shift held).
type Input =
    | { readonly by: 'press'; readonly modified: boolean; readonly shift: boolean; readonly tick: boolean }
    | { readonly by: 'key'; readonly shift: boolean }
    | { readonly by: 'long press' };

/**
 * Pictures in a layout grid (interact's grid), as many to a row as `--st-thumbnail` fits. An item's actions open in a
 * popover of buttons against its actions cell, as interact has no menu of its own to anchor there. The picks of
 * `bulk` are the grid's selection; interact has no primary action on a press, Shift extending, or long press, so the
 * grid tells them apart from the input that led to a selection change.
 */
export function PictureGrid(props: PictureGridProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const [measured, setMeasured] = createSignal(0);
    const columnWidth = () => (measured() > 0 ? measured() : UNMEASURED);
    const [open, setOpen] = createSignal<string | null>(null);
    const [opening, setOpening] = createSignal<string | null>(null);
    const [picks, setPicks] = createSignal<readonly string[]>([]);
    const actionCells = new Map<string, HTMLElement>();
    const items = createMemo(() => props.items);
    // Picks of items no longer listed fall away.
    const picked = createMemo(() => {
        const listed = new Set(items());
        return picks().filter((id) => listed.has(id));
    });
    const current = () => opening() ?? props.current ?? null;
    let input: Input = { by: 'key', shift: false };
    // A long press picked its item itself: the press it ends is not a pick.
    let swallow = false;
    // The item picked or unpicked last, where a run picked with Shift starts.
    let anchor: string | null = null;

    const openItem = (id: string) => {
        const until = props.onOpen?.(id);
        if (until === undefined) return;
        setOpening(id);
        const done = () => {
            if (opening() === id) setOpening(null);
        };
        void Promise.resolve(until).then(done, done);
        control.settle(until);
    };
    // The items from `anchor` to `to`, in order.
    const runTo = (to: string): readonly string[] => {
        const all = items();
        const [from, at] = [all.indexOf(anchor ?? to), all.indexOf(to)];
        return from < 0 || at < 0 ? [to] : all.slice(Math.min(from, at), Math.max(from, at) + 1);
    };
    const pick = (next: readonly string[]) => {
        const now = picked();
        const toggled = next.find((id) => !now.includes(id)) ?? now.find((id) => !next.includes(id));
        if (input.by !== 'long press' && input.shift && toggled !== undefined) {
            setPicks([...new Set([...now, ...runTo(toggled)])]);
        } else setPicks(next);
        if (toggled !== undefined) anchor = toggled;
    };
    const clear = () => {
        setPicks([]);
        anchor = null;
    };
    // Whether a selection change starts or goes on picking, rather than being a press on an item.
    const picking = () =>
        props.bulk !== undefined && (picked().length > 0 || input.by !== 'press' || input.modified || input.tick);

    const options = {
        get label() {
            return string(props.label);
        },
        get items() {
            return items();
        },
        get itemLabels() {
            return Object.fromEntries(items().map((id) => [id, string(props.item(id).title)]));
        },
        get selected() {
            return picked();
        },
        get multiple() {
            return props.bulk !== undefined;
        },
        get columnWidth() {
            return columnWidth();
        },
        get rowHeight() {
            return columnWidth();
        },
        get actions() {
            return props.actions === undefined ? null : string(MORE);
        },
        get actionsOpen() {
            return open();
        },
        // A press picks (interact's `pick`); while nothing is picked, a plain one opens the item instead.
        onSelectedChange: (next: readonly (string | number)[], change: Change) => {
            const ids = next.map(String);
            if (swallow) {
                swallow = false;
                change.wait(Promise.reject(new Error('kept')));
                return;
            }
            if (picking()) {
                pick(ids);
                return;
            }
            change.wait(Promise.reject(new Error('kept')));
            const pressed = ids.find((id) => !picked().includes(id));
            if (input.by === 'press' && pressed !== undefined) openItem(pressed);
        },
        // Enter, or in a grid picking one at most, Enter after selecting.
        onAction: (effect: { item: string | number }) => {
            if (input.by === 'key') openItem(String(effect.item));
        },
        // A press opens them on its release, where a popover shown at once is light-dismissed by that same release.
        onActions: (effect: { item: string | number }) => {
            setTimeout(() => setOpen(String(effect.item)));
        },
    };
    const grid = createGrid(options);
    const root = untrack(() => grid.view().root);
    const view = createMemo(() => grid.view().root);
    const rootProps = grid.propsOf(root) as Readonly<Record<string, unknown>>;
    // A row holds an item's cell and its actions cell for each item when the grid offers actions.
    const sizes = () => {
        const perRow = Math.max(1, Number(rootProps['aria-colcount'] ?? 1) / (props.actions === undefined ? 1 : 2));
        return {
            '--st-picture-column': `calc(100% / ${perRow})`,
            '--st-picture-grid-height': `${Number(rootProps['aria-rowcount'] ?? 0) * columnWidth()}px`,
        };
    };
    // Each part by a key that outlives a view: a row by its first item, a cell by its item and name.
    const keyed = createMemo(() => {
        const rows: string[] = [];
        const parts = new Map<string, Part>();
        const cellsOf = new Map<string, string[]>();
        for (const part of partsIn(view())) {
            if (part.name !== 'row') {
                parts.set(part.name, part);
                continue;
            }
            const cells: string[] = [];
            let item: string | undefined;
            for (const cell of partsIn(part)) {
                item = itemIn(cell) ?? item;
                const key = `${cell.name}:${item ?? ''}`;
                parts.set(key, cell);
                cells.push(key);
            }
            const key = `row:${cells[0] ?? ''}`;
            parts.set(key, part);
            rows.push(key);
            cellsOf.set(key, cells);
        }
        return { rows, parts, cellsOf };
    });
    const partOf = (key: string) => keyed().parts.get(key)!;
    const opened = createMemo(() => {
        const id = open();
        return id === null || props.actions === undefined ? null : { id, actions: props.actions(id) };
    });
    const run = (action: Extract<MenuAction, { onPress: unknown }>) => {
        setOpen(null);
        return action.onPress();
    };
    // Not `actions`: that is the actions cell's part, which the grid's style sizes as a corner button.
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
                            onPress={() => run(action)}
                        />
                    )
                }
            </For>
        </div>
    ));
    const drawCell = (key: string) => {
        const [name, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        if (name === 'actions') {
            return (
                <div {...grid.propsOf(partOf(key))} ref={(element: HTMLElement) => actionCells.set(id, element)}>
                    <Icon name="more" />
                    <span data-part="label">
                        <TextView text={MORE} />
                    </span>
                </div>
            );
        }
        const item = createMemo(() => props.item(id));
        return (
            <div
                {...grid.propsOf(partOf(key))}
                data-item={id}
                data-current={current() === id ? '' : undefined}
                aria-current={current() === id ? 'true' : undefined}
            >
                <Show when={props.bulk !== undefined}>
                    <span data-part="tick" aria-hidden="true" />
                </Show>
                <Show when={item().picture} fallback={<span data-part="no-picture" aria-hidden="true" />}>
                    {(picture) =>
                        item().video === true ? (
                            <video data-part="picture" src={picture()} muted preload="metadata" aria-hidden="true" />
                        ) : (
                            <img data-part="picture" src={picture()} alt="" loading="lazy" />
                        )
                    }
                </Show>
                <span data-part="title">
                    <TextView text={item().title} />
                </span>
            </div>
        );
    };
    // The input that leads to the next selection change, a long press, Shift with the arrows, and Escape.
    const itemAt = (target: EventTarget | null) =>
        target instanceof Element ? (target.closest('[data-item]')?.getAttribute('data-item') ?? null) : null;
    let held: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;
    const letGo = () => {
        if (held !== null) clearTimeout(held.timer);
        held = null;
    };
    const listen = (element: HTMLElement) => {
        element.addEventListener(
            'pointerdown',
            (event) => {
                input = {
                    by: 'press',
                    modified: event.ctrlKey || event.metaKey || event.shiftKey,
                    shift: event.shiftKey,
                    tick: event.target instanceof Element && event.target.closest('[data-part=tick]') !== null,
                };
                const id = itemAt(event.target);
                letGo();
                if (props.bulk === undefined || event.pointerType !== 'touch' || id === null) return;
                held = {
                    x: event.clientX,
                    y: event.clientY,
                    timer: setTimeout(() => {
                        held = null;
                        input = { by: 'long press' };
                        swallow = true;
                        const now = picked();
                        pick(now.includes(id) ? now.filter((each) => each !== id) : [...now, id]);
                    }, LONG_PRESS_MS),
                };
            },
            true,
        );
        element.addEventListener('pointermove', (event) => {
            if (held !== null && Math.hypot(event.clientX - held.x, event.clientY - held.y) > LONG_PRESS_SLOP) letGo();
        });
        element.addEventListener('pointerup', letGo);
        element.addEventListener('pointercancel', letGo);
        element.addEventListener(
            'keydown',
            (event) => {
                input = { by: 'key', shift: event.shiftKey };
                if (props.bulk === undefined) return;
                if (event.key === 'Escape' && picked().length > 0) {
                    clear();
                    return;
                }
                // interact's grid doesn't extend by Shift with the arrows: the move is made without Shift, and the
                // item it lands on picked with the run to it.
                if (!event.shiftKey || !ARROWS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                const from = element.querySelector('[role=gridcell][data-active]');
                anchor ??= itemAt(from);
                element.dispatchEvent(
                    new KeyboardEvent('keydown', { key: event.key, code: event.code, bubbles: true }),
                );
                queueMicrotask(() => {
                    const to = itemAt(element.querySelector('[role=gridcell][data-active]'));
                    if (to !== null) setPicks([...new Set([...picked(), ...runTo(to)])]);
                });
            },
            true,
        );
    };
    onCleanup(letGo);
    const Bar = () => (
        <div data-part="bulk">
            <span data-part="count" role="status">
                <TextView text={text`${picked().length} selected`} />
            </span>
            <For each={props.bulk?.(picked()) ?? []}>
                {(action) =>
                    'command' in action ? (
                        <Button command={action.command} />
                    ) : (
                        <Button
                            label={action.label}
                            icon={action.icon}
                            tone={action.tone}
                            disabled={action.disabled}
                            onPress={async () => {
                                await action.onPress();
                                clear();
                            }}
                        />
                    )
                }
            </For>
            <Button label={CLEAR} icon="clear" onPress={clear} />
        </div>
    );
    const resized = new ResizeObserver((entries) => {
        for (const entry of entries) setMeasured((entry.target as HTMLElement).offsetWidth);
    });
    onCleanup(() => {
        resized.disconnect();
        actionCells.clear();
    });
    return (
        <Standalone state={control} kit="picture-grid">
            <Show when={picked().length > 0} fallback={drawChild(props.header)}>
                <Bar />
            </Show>
            <span
                data-part="column"
                aria-hidden="true"
                ref={(element: HTMLElement) => {
                    setMeasured(element.offsetWidth);
                    resized.observe(element);
                }}
            />
            <div {...rootProps} style={sizes()} ref={listen}>
                <For each={[...keyed().parts.keys()].filter((key) => !key.includes(':'))}>
                    {(key) => <div {...grid.propsOf(partOf(key))} />}
                </For>
                <For each={keyed().rows}>
                    {(row) => (
                        <div {...grid.propsOf(partOf(row))}>
                            <For each={keyed().cellsOf.get(row) ?? []}>{(cell) => drawCell(cell)}</For>
                        </div>
                    )}
                </For>
            </div>
            <span {...grid.liveRegion} />
            <Show when={opened()} keyed>
                {(shown) => {
                    const cell = actionCells.get(shown.id);
                    const anchor = cell === undefined ? undefined : anchorOf(cell);
                    return (
                        <Popover title={props.item(shown.id).title} anchor={anchor} onClose={() => setOpen(null)}>
                            {Actions({ actions: shown.actions })}
                        </Popover>
                    );
                }}
            </Show>
        </Standalone>
    );
}
