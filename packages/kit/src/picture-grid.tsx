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
import { component } from './view.ts';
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
// The column width in CSS pixels until the thumbnail token's width is measured: 8em at the default 16px.
const UNMEASURED = 128;

/**
 * Pictures in a layout grid (interact's grid), as many to a row as `--st-thumbnail` fits. An item's actions open in a
 * popover of buttons against its actions cell, as interact has no menu of its own to anchor there.
 */
export function PictureGrid(props: PictureGridProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const [measured, setMeasured] = createSignal(0);
    const columnWidth = () => (measured() > 0 ? measured() : UNMEASURED);
    const [open, setOpen] = createSignal<string | null>(null);
    const actionCells = new Map<string, HTMLElement>();
    const items = createMemo(() => props.items);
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
            return props.selected === null || props.selected === undefined ? [] : [props.selected];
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
        onSelectedChange: (next: readonly (string | number)[], change: Change) => {
            const id = next[0];
            // Pressing the item selected unselects it in interact's selection; the app's choice stays.
            if (id === undefined) {
                change.wait(Promise.reject(new Error('kept')));
                return;
            }
            const until = props.onSelect?.(String(id));
            if (until === undefined) return;
            change.wait(until);
            control.settle(until);
        },
        onActions: (effect: { item: string | number }) => setOpen(String(effect.item)),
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
    const Actions = component((p: { actions: readonly MenuAction[] }) => (
        <div data-part="actions">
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
        const item = () => props.item(id);
        return (
            <div {...grid.propsOf(partOf(key))}>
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
    const resized = new ResizeObserver((entries) => {
        for (const entry of entries) setMeasured((entry.target as HTMLElement).offsetWidth);
    });
    onCleanup(() => {
        resized.disconnect();
        actionCells.clear();
    });
    return (
        <Standalone state={control} kit="picture-grid">
            <span
                data-part="column"
                aria-hidden="true"
                ref={(element: HTMLElement) => {
                    setMeasured(element.offsetWidth);
                    resized.observe(element);
                }}
            />
            <div {...rootProps} style={sizes()}>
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
