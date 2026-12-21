import { For, Show, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { createGrid } from '@pterror/interact-solid/2/grid';
import type { Headless } from '@pterror/interact-solid/ready';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { itemMenus } from './item-menus.tsx';
import { TextView, useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import { openPresses } from './where.ts';
import type { PictureGridProps, Where } from './api.ts';

type Part = Parameters<Headless['propsOf']>[0];
type Content = Part['content'][number];
// interact's selection: every item from `from` to `to` (null: an end), the latest interval holding an item deciding.
type Interval = {
    readonly selected: boolean;
    readonly from: string | number | null;
    readonly to: string | number | null;
};

const partsIn = (part: Part): readonly Part[] =>
    (part.content as readonly ({ part: Part } | object)[]).flatMap((child) => ('part' in child ? [child.part] : []));

// A part's identity: its id, which parts drawn for each of several items share, and its item.
const identityOf = (part: Part): string => `${String(part.id)}\u0000${String(part.item)}`;

const itemIn = (part: Part): string | undefined => {
    const child = (part.content as readonly ({ item: string | number } | object)[]).find((each) => 'item' in each);
    return child === undefined ? undefined : String(child.item);
};

const MORE = text`More`;
const CLEAR = text`Clear`;
// The column width in CSS pixels until the thumbnail token's width is measured: 8em at the default 16px.
const UNMEASURED = 128;
// The picks as intervals, a run of neighbors one interval; and back, in the items' order.
const intervalsOf = (items: readonly string[], picked: readonly string[]): Interval[] => {
    const set = new Set(picked);
    const runs: Interval[] = [];
    let from: string | null = null;
    for (const [at, id] of items.entries()) {
        if (set.has(id)) from ??= id;
        if (from !== null && (!set.has(id) || at === items.length - 1))
            runs.push({ selected: true, from, to: set.has(id) ? id : items[at - 1]! });
        if (!set.has(id)) from = null;
    }
    return runs;
};
const pickedIn = (items: readonly string[], intervals: readonly Interval[]): string[] => {
    const rank = new Map(items.map((id, at) => [id, at]));
    const decided = items.map(() => false);
    for (const { selected, from, to } of intervals) {
        const first = from === null ? 0 : (rank.get(String(from)) ?? -1);
        const last = to === null ? items.length - 1 : (rank.get(String(to)) ?? -1);
        for (let at = Math.max(first, 0); first >= 0 && at <= last; at++) decided[at] = selected;
    }
    return items.filter((_, at) => decided[at] === true);
};

/**
 * Pictures in a layout grid (interact's grid), as many to a row as `--st-thumbnail` fits. An item's actions cell is a
 * menu button opening its actions in interact's menu, which the cell holds. The picks of
 * `bulk` are the grid's selection: interact's grid activates an item on a press while nothing is selected and toggles
 * it while anything is; a press on the corner tick, the kit's own part, toggles it at any time.
 */
export function PictureGrid(props: PictureGridProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const [measured, setMeasured] = createSignal(0);
    const columnWidth = () => (measured() > 0 ? measured() : UNMEASURED);
    const [opening, setOpening] = createSignal<string | null>(null);
    const [picks, setPicks] = createSignal<readonly string[]>([]);
    const items = createMemo(() => props.items);
    // Picks of items no longer listed fall away.
    const picked = createMemo(() => {
        const listed = new Set(items());
        return picks().filter((id) => listed.has(id));
    });
    const current = () => opening() ?? props.current ?? null;
    // The item whose corner tick the press under way went down on.
    let ticked: string | null = null;
    const menus = itemMenus(items, () => props.actions, control);

    const openItem = (id: string, where: Where) => {
        const until = props.onOpen?.(id, where);
        if (until === undefined) return;
        setOpening(id);
        const done = () => {
            if (opening() === id) setOpening(null);
        };
        void Promise.resolve(until).then(done, done);
        control.settle(until);
    };
    const clear = () => void setPicks([]);
    // Set once the grid is drawn.
    let presses: { pressed: (id: string) => void } | null = null;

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
            return intervalsOf(items(), picked());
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
        get submenus() {
            return menus.submenus();
        },
        get menuItemLabels() {
            return menus.menuItemLabels();
        },
        get disabledMenuItems() {
            return menus.disabledMenuItems();
        },
        // Without `bulk` the grid's own selection is refused: the app's value stays empty.
        onSelectedChange: (next: readonly Interval[]) => {
            if (props.bulk !== undefined) setPicks(pickedIn(items(), next));
        },
        onAction: (effect: { item: string | number }) => {
            const id = String(effect.item);
            if (props.bulk !== undefined && ticked === id) {
                const now = picked();
                setPicks(now.includes(id) ? now.filter((each) => each !== id) : [...now, id]);
            } else if (presses !== null) presses.pressed(id);
            else openItem(id, 'here');
        },
        onMenuAction: menus.choose,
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
    // Each part by a key that outlives a view: a row by its first item, a cell by its item and name; and every part by
    // its identity (`held`), for the parts cells hold.
    const keyed = createMemo(() => {
        const rows: string[] = [];
        const parts = new Map<string, Part>();
        const held = new Map<string, Part>();
        const index = (part: Part) => {
            held.set(identityOf(part), part);
            for (const child of partsIn(part)) index(child);
        };
        index(view());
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
        return { rows, parts, cellsOf, held };
    });
    const partOf = (key: string) => keyed().parts.get(key)!;
    // A part interact holds inside a cell (an actions cell's menu and its items), drawn by identity, so its element
    // outlives a view.
    const contentKey = (content: Content, at: number) =>
        'part' in content
            ? `part:${identityOf(content.part)}`
            : 'item' in content
              ? `item:${String(content.item)}`
              : `text:${at}`;
    const Held = (p: { id: string }): JSX.Element => {
        const part = () => keyed().held.get(p.id);
        const keys = createMemo(() => (part()?.content ?? []).map(contentKey));
        const content = () => (
            <For each={keys()}>
                {(key) => {
                    const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
                    if (kind === 'part') return <Held id={rest} />;
                    if (kind === 'item') return menus.isItem(rest) ? <menus.MenuItem id={rest} /> : null;
                    const at = Number(rest);
                    return (
                        <>
                            {() => {
                                const said = part()?.content[at];
                                return said !== undefined && 'text' in said ? said.text : '';
                            }}
                        </>
                    );
                }}
            </For>
        );
        return (
            <Show when={part()}>
                {(now) =>
                    untrack(() => now().inline === true) ? (
                        <span {...grid.propsOf(now())}>{content()}</span>
                    ) : (
                        <div {...grid.propsOf(now())}>{content()}</div>
                    )
                }
            </Show>
        );
    };
    const drawCell = (key: string) => {
        const [name, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
        if (name === 'actions') {
            return (
                <div {...grid.propsOf(partOf(key))}>
                    <Icon name="more" />
                    <span data-part="label">
                        <TextView text={MORE} />
                    </span>
                    <For each={partsIn(partOf(key)).map(identityOf)}>{(held) => <Held id={held} />}</For>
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
    const itemAt = (target: EventTarget | null) =>
        target instanceof Element ? (target.closest('[data-item]')?.getAttribute('data-item') ?? null) : null;
    const listen = (element: HTMLElement) => {
        presses = openPresses(
            element,
            (target) => itemAt(target) ?? undefined,
            openItem,
            () => props.bulk === undefined,
        );
        element.addEventListener(
            'pointerdown',
            (event) => {
                const onTick = event.target instanceof Element && event.target.closest('[data-part=tick]') !== null;
                ticked = onTick ? itemAt(event.target) : null;
            },
            true,
        );
        // Escape clears the picks: the bulk bar's Clear, by key; in an actions menu it closes the menu only.
        element.addEventListener('keydown', (event) => {
            const inMenu = event.target instanceof Element && event.target.closest('[role=menu]') !== null;
            if (event.key === 'Escape' && !inMenu && picked().length > 0) clear();
        });
    };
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
        </Standalone>
    );
}
