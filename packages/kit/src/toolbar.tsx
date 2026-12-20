import { Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Toolbar as InteractToolbar } from '@pterror/interact-solid/2/toolbar';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { TextView, useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { ToolbarItem, ToolbarProps } from './api.ts';

type Toggle = Extract<ToolbarItem, { pressed: boolean }>;
const isToggle = (item: ToolbarItem): item is Toggle => typeof item.pressed === 'boolean';

/**
 * A row of tools, one stop in the tab order, the arrows moving among them (interact's toolbar). A press runs the
 * tool's `onPress`, or asks a toggle's `onChange` for its other state; while the promise runs the toolbar is busy, and a
 * rejection shows as a note at it.
 */
export function Toolbar(props: ToolbarProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    const byId = createMemo(() => new Map(props.items.map((item) => [item.id, item])));
    const ids = createMemo(() => props.items.map((item) => item.id));
    const labels = createMemo(() => Object.fromEntries(props.items.map((item) => [item.id, string(item.label)])));
    const toggles = createMemo(() => props.items.filter(isToggle).map((item) => item.id));
    const pressed = createMemo(() =>
        props.items.filter((item) => isToggle(item) && item.pressed).map((item) => item.id),
    );
    const disabled = createMemo(() => props.items.filter((item) => item.disabled === true).map((item) => item.id));
    const run = (until: PromiseLike<unknown> | void) => {
        if (until !== undefined) control.settle(until);
    };
    return (
        <Standalone state={control} kit="toolbar">
            <InteractToolbar
                {...{
                    get items() {
                        return ids();
                    },
                    get itemLabels() {
                        return labels();
                    },
                    get toggles() {
                        return toggles();
                    },
                    get pressed() {
                        return pressed();
                    },
                    get disabledItems() {
                        return disabled();
                    },
                    get label() {
                        return string(props.label);
                    },
                    item: (id: string | number) => (
                        <Show when={byId().get(String(id))}>{(item) => <Tool item={item()} />}</Show>
                    ),
                    onPress: (effect: { item: string | number }) => {
                        const item = byId().get(String(effect.item));
                        if (item === undefined || isToggle(item) || control.busy()) return;
                        run(item.onPress());
                    },
                    // A press flips one toggle; the list given is every toggle pressed after it.
                    onPressedChange: held(control, (next: readonly (string | number)[]) => {
                        const now = new Set(next.map(String));
                        const flipped = props.items.find((item) => isToggle(item) && now.has(item.id) !== item.pressed);
                        return flipped === undefined || !isToggle(flipped)
                            ? undefined
                            : flipped.onChange(now.has(flipped.id));
                    }),
                }}
            />
        </Standalone>
    );
}

// A tool's content: its sample, else its icon, and its label, which names it; drawn only as a tooltip when the tool is
// icon-only or shows a sample.
function Tool(props: { item: ToolbarItem }): JSX.Element {
    const hidden = () => props.item.iconOnly === true || props.item.sample !== undefined;
    return (
        <span
            data-tool={props.item.id}
            data-icon-only={hidden() ? '' : undefined}
            data-pressed={isToggle(props.item) && props.item.pressed ? '' : undefined}
        >
            <Show
                when={props.item.sample === undefined}
                fallback={
                    <span data-part="sample" aria-hidden="true">
                        {drawChild(props.item.sample)}
                    </span>
                }
            >
                <Show when={props.item.icon}>{(name) => <Icon name={name()} />}</Show>
            </Show>
            <span data-part="label" data-hidden={hidden() ? '' : undefined}>
                <TextView text={props.item.label} />
            </span>
            <Show when={hidden()}>
                <span data-part="tooltip" aria-hidden="true">
                    <TextView text={props.item.label} />
                </span>
            </Show>
        </span>
    );
}
