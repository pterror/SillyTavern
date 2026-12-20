import { For, Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { FullListbox } from '@pterror/interact-solid/2/full-listbox';
import { held } from './change.ts';
import { createSettle } from './field.tsx';
import { Look } from './name.tsx';
import { TextView, useTextString } from './text.tsx';
import type { CollectionProps, ItemProps, Placement } from './api.ts';

// An item's height in CSS pixels: the list is windowed by it, so every item draws one line.
const ROW_HEIGHT = 32;

type Interval = {
    readonly selected: boolean;
    readonly from: string | number | null;
    readonly to: string | number | null;
};

/** Where `next` (the order after one item moved) puts the item that moved, or null when nothing moved. */
export function placementOf(
    before: readonly string[],
    next: readonly string[],
): { readonly id: string; readonly placement: Placement } | null {
    let first = 0;
    while (first < next.length && next[first] === before[first]) first++;
    if (first === next.length) return null;
    let last = next.length - 1;
    while (last > first && next[last] === before[last]) last--;
    // Moved up: it now sits at `first`; moved down: at `last`.
    const at = next[first] === before[last] ? first : last;
    const id = next[at]!;
    const placement = at + 1 < next.length ? { before: next[at + 1]! } : { after: next[at - 1]! };
    return { id, placement };
}

function ItemView(props: { item: ItemProps }): JSX.Element {
    return (
        <span data-part="item">
            <span data-part="title">
                <Show when={props.item.look} fallback={<TextView text={props.item.title} />}>
                    {(thing) => (
                        <Look thing={thing()}>
                            <TextView text={props.item.title} />
                        </Look>
                    )}
                </Show>
            </span>
            <For each={props.item.badges ?? []}>
                {(badge) => (
                    <span data-kit="badge">
                        <TextView text={badge} />
                    </span>
                )}
            </For>
            <Show when={props.item.meta}>
                {(meta) => (
                    <span data-part="meta">
                        <TextView text={meta()} />
                    </span>
                )}
            </Show>
        </span>
    );
}

/**
 * Items by id in a listbox (interact's full listbox), windowed, so a thousand items cost what ten do. The selection is
 * the app's: `selected` is what shows chosen, and choosing one by keyboard or pointer calls `onSelect`. With
 * `onReorder`, Alt+Arrow (Home, End) or a drag moves an item; the new order shows until its promise settles, and goes
 * back if it rejects. `onLoadMore` is called when the last item comes into view, for the app to load the next ones.
 */
export function Collection(props: CollectionProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const items = createMemo(() => new Map(props.items.map((id) => [id, props.item(id)])));
    const last = () => props.items.at(-1);
    const drawn = (id: string) => {
        if (id === last() && props.onLoadMore !== undefined) queueMicrotask(() => props.onLoadMore?.());
    };
    return (
        <div data-kit="collection" aria-busy={control.busy() ? 'true' : undefined}>
            <FullListbox
                {...{
                    get items() {
                        return props.items;
                    },
                    get itemLabels() {
                        return Object.fromEntries([...items()].map(([id, item]) => [id, string(item.title)]));
                    },
                    get selected(): readonly Interval[] {
                        const id = props.selected;
                        return id === undefined || id === null ? [] : [{ selected: true, from: id, to: id }];
                    },
                    get label() {
                        return string(props.label);
                    },
                    get rowHeight() {
                        return ROW_HEIGHT;
                    },
                    item: (id: string | number) => {
                        const key = String(id);
                        drawn(key);
                        return <Show when={items().get(key)}>{(item) => <ItemView item={item()} />}</Show>;
                    },
                    onSelectedChange: (next: readonly Interval[]) => {
                        const chosen = next.findLast((interval) => interval.selected)?.to;
                        if (chosen !== undefined && chosen !== null && String(chosen) !== props.selected)
                            props.onSelect?.(String(chosen));
                    },
                    onItemsChange: held(control, (next: readonly (string | number)[]) => {
                        const moved = placementOf(props.items, next.map(String));
                        if (moved === null || props.onReorder === undefined) return undefined;
                        return props.onReorder(moved.id, moved.placement);
                    }),
                }}
            />
            <Show when={control.failure()}>
                {(why) => (
                    <p data-part="error" role="alert">
                        <TextView text={why()} />
                    </p>
                )}
            </Show>
        </div>
    );
}
