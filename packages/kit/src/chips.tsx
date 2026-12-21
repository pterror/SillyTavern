import { For, Show, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { Look } from './name.tsx';
import { TextView, useTextString } from './text.tsx';
import type { ChipsProps } from './api.ts';

// Past this many, the rest wait behind a "…" button, so a card with hundreds of tags draws as fast as one with few.
const SHOWN_AT_FIRST = 50;

/**
 * A list of chips: pills, each a label in its look, cut with an ellipsis when too wide (the whole label then shows on
 * hover). `end(id)`: what a chip holds after its label (its menu, its remove button).
 */
export function ChipList(props: {
    ids: readonly string[];
    label: (id: string) => Text;
    look: (id: string) => string | undefined;
    end?: ((id: string) => JSX.Element) | undefined;
}): JSX.Element {
    const string = useTextString();
    const [all, setAll] = createSignal(false);
    const shown = createMemo(() => (all() ? props.ids : props.ids.slice(0, SHOWN_AT_FIRST)));
    const hidden = () => props.ids.length - shown().length;
    // A cut label's whole text, as the hover title only while it is cut.
    const titled = (event: PointerEvent, id: string) => {
        const label = event.currentTarget as HTMLElement;
        if (label.scrollWidth > label.clientWidth) label.title = string(props.label(id));
        else label.removeAttribute('title');
    };
    return (
        <ul data-part="chips">
            <For each={shown()}>
                {(id) => (
                    <li data-part="chip" data-item={id}>
                        <span data-part="chip-label" onPointerEnter={(event) => titled(event, id)}>
                            <Show when={props.look(id)} fallback={<TextView text={props.label(id)} />}>
                                {(thing) => (
                                    <Look thing={thing()}>
                                        <TextView text={props.label(id)} />
                                    </Look>
                                )}
                            </Show>
                        </span>
                        {props.end?.(id)}
                    </li>
                )}
            </For>
            <Show when={hidden() > 0}>
                <li data-part="chip" data-more="">
                    <Button label={text`Show ${hidden()} more`} icon="more" iconOnly onPress={() => void setAll(true)} />
                </li>
            </Show>
        </ul>
    );
}

/** Short labels as chips, read only (a character's tags, collapsed). */
export const Chips = (props: ChipsProps): JSX.Element => {
    const byId = createMemo(() => new Map(props.items.map((item) => [item.id, item])));
    return (
        <Show when={props.items.length > 0}>
            <ChipList
                ids={props.items.map((item) => item.id)}
                label={(id) => byId().get(id)?.label ?? text``}
                look={(id) => byId().get(id)?.look}
            />
        </Show>
    );
};
