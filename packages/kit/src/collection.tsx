import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { FullListbox } from '@pterror/interact-solid/2/full-listbox';
import { held } from './change.ts';
import { createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { Look } from './name.tsx';
import { TextView, useTextString } from './text.tsx';
import type { CollectionProps, ItemProps, Placement } from './api.ts';

// An item's height in CSS pixels: the list is windowed by it, so every item draws one line. style.css sizes the
// listbox by it too.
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

// `data-item`: the item's id, its identity for tests.
// `grip`: where a touch drags the item instead of scrolling the list; a mouse drags it anywhere.
function ItemView(props: { id: string; item: ItemProps; grip: boolean }): JSX.Element {
    return (
        <span data-part="item" data-item={props.id}>
            <Show when={props.grip}>
                <span data-part="drag" aria-hidden="true">
                    <Icon name="drag" />
                </span>
            </Show>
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
    // interact keys a group by a string: its heading as the locale words it.
    const groups = createMemo(() => {
        const of: Record<string, string> = {};
        for (const [id, item] of items()) if (item.group !== undefined) of[id] = string(item.group);
        return of;
    });
    // Memos: interact reads these once per item.
    const labels = createMemo(() => Object.fromEntries([...items()].map(([id, item]) => [id, string(item.title)])));
    const groupLabels = createMemo(() => Object.fromEntries(Object.values(groups()).map((group) => [group, group])));
    // A group's heading takes a row of its own, before the group's first item.
    const headings = () => {
        let count = 0;
        let last: string | undefined;
        for (const id of props.items) {
            const group = groups()[id];
            if (group !== undefined && group !== last) count++;
            last = group;
        }
        return count;
    };
    // How many times each item is drawn now: the window draws only those in view.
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
    // Asked again whenever the last item is in view and onLoadMore is given: after a load, or when the app gives
    // onLoadMore back.
    createEffect(
        () => {
            const end = props.items.at(-1);
            const more = props.onLoadMore;
            return end !== undefined && more !== undefined && drawn().has(end) ? more : undefined;
        },
        (more) => {
            more?.();
        },
    );
    return (
        <div
            data-kit="collection"
            aria-busy={control.busy() ? 'true' : undefined}
            style={{ '--st-collection-rows': String(props.items.length + headings()) }}
        >
            <FullListbox
                {...{
                    get items() {
                        return props.items;
                    },
                    get itemLabels() {
                        return labels();
                    },
                    get itemGroups() {
                        return groups();
                    },
                    get groupLabels() {
                        return groupLabels();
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
                        count(key, 1);
                        onCleanup(() => count(key, -1));
                        return (
                            <Show when={items().get(key)}>
                                {(item) => <ItemView id={key} item={item()} grip={props.onReorder !== undefined} />}
                            </Show>
                        );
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
