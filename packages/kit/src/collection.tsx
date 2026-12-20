import { Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Listbox } from '@pterror/interact-solid/2/listbox';
import { TextView, useTextString } from './text.tsx';
import type { CollectionProps } from './api.ts';

/**
 * Items by id in a listbox (interact's), each drawn as its title and, at the end, its meta; choosing one by keyboard
 * or pointer calls `onSelect`. The selection is the app's: `selected` is what shows chosen.
 */
export function Collection(props: CollectionProps): JSX.Element {
    const string = useTextString();
    const items = createMemo(() => props.items.map((id) => ({ id, ...props.item(id) })));
    const byId = createMemo(() => new Map(items().map((item) => [item.id, item])));
    return (
        <div data-kit="collection">
            <Listbox
                {...{
                    get items() {
                        return props.items;
                    },
                    get itemLabels() {
                        return Object.fromEntries(items().map((item) => [item.id, string(item.title)]));
                    },
                    get selected() {
                        return props.selected === undefined || props.selected === null ? [] : [props.selected];
                    },
                    get label() {
                        return string(props.label);
                    },
                    item: (id: string | number) => {
                        const item = byId().get(String(id));
                        return (
                            <Show when={item}>
                                {(shown) => (
                                    <span data-part="item">
                                        <TextView text={shown().title} />
                                        <Show when={shown().meta}>
                                            {(meta) => (
                                                <span data-part="meta">
                                                    <TextView text={meta()} />
                                                </span>
                                            )}
                                        </Show>
                                    </span>
                                )}
                            </Show>
                        );
                    },
                    onSelectedChange: (next: readonly (string | number)[]) => {
                        const chosen = next.at(-1);
                        if (chosen !== undefined) props.onSelect?.(String(chosen));
                    },
                }}
            />
        </div>
    );
}
