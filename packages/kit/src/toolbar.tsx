import { Show, createEffect, createMemo, createSignal, createUniqueId, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Toolbar as InteractToolbar } from '@pterror/interact-solid/2/toolbar';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { Popover, anchorOf } from './popover.tsx';
import { TextView, useTextString } from './text.tsx';
import { ToggleButton } from './toggle-button.tsx';
import { component, drawChild } from './view.ts';
import type { ToolbarItem, ToolbarProps } from './api.ts';

type Toggle = Extract<ToolbarItem, { onChange: unknown }>;
type Action = Exclude<ToolbarItem, Toggle>;
const isToggle = (item: ToolbarItem): item is Toggle => item.onChange !== undefined;

// Not an id an app gives: theirs name their tools.
const MORE = 'kit:more';
const MORE_LABEL = text`More`;

/**
 * A row of tools, one stop in the tab order, the arrows moving among them (interact's toolbar). A press runs the
 * tool's `onPress`, or asks a toggle's `onChange` for its other state; while the promise runs the toolbar is busy, and a
 * rejection shows as a note at it. Tools past its width are listed by a trailing "More" tool, in a popover.
 */
export function Toolbar(props: ToolbarProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    // How many tools the row shows; null: all of them.
    const [fit, setFit] = createSignal<number | null>(null);
    const [moreOpen, setMoreOpen] = createSignal(false);
    const inRow = createMemo(() => {
        const n = fit();
        return n === null ? props.items : props.items.slice(0, n);
    });
    const over = createMemo(() => {
        const n = fit();
        return n === null ? [] : props.items.slice(n);
    });
    const byId = createMemo(() => new Map(props.items.map((item) => [item.id, item])));
    const ids = createMemo(() => [...inRow().map((item) => item.id), ...(over().length > 0 ? [MORE] : [])]);
    const labels = createMemo(() => ({
        ...Object.fromEntries(props.items.map((item) => [item.id, string(item.label)])),
        [MORE]: string(MORE_LABEL),
    }));
    const toggles = createMemo(() =>
        inRow()
            .filter(isToggle)
            .map((item) => item.id),
    );
    const pressed = createMemo(() =>
        inRow()
            .filter((item) => isToggle(item) && item.pressed)
            .map((item) => item.id),
    );
    const disabled = createMemo(() =>
        inRow()
            .filter((item) => item.disabled === true)
            .map((item) => item.id),
    );
    const run = (until: PromiseLike<unknown> | void) => {
        if (until !== undefined) control.settle(until);
    };

    let box: HTMLElement | undefined;
    let more: HTMLElement | undefined;
    const buttonsOf = (row: Element) =>
        [...row.querySelectorAll('[data-tool]')].map((tool) => tool.closest('button')).filter((each) => each !== null);
    // Draws every tool, then keeps those whose end, with a More tool after it, is within the row.
    const measure = () => {
        const row = box?.querySelector('[role=toolbar]');
        if (!row) return;
        setFit(null);
        setMoreOpen(false);
        queueMicrotask(() => {
            const width = row.clientWidth;
            const buttons = buttonsOf(row).map((button) => button.getBoundingClientRect());
            const start = buttons[0]?.left;
            if (width === 0 || start === undefined) return;
            const ends = buttons.map((each) => each.right - start);
            if ((ends.at(-1) ?? 0) <= width) return;
            const gap = buttons.length > 1 ? buttons[1]!.left - buttons[0]!.right : 0;
            const moreWidth = Math.min(...buttons.map((each) => each.width)) + gap;
            setFit(ends.filter((end) => end + moreWidth <= width).length);
        });
    };
    onSettled(() => {
        if (!box) return;
        const resized = new ResizeObserver(measure);
        resized.observe(box);
        return () => resized.disconnect();
    });
    createEffect(
        () => props.items.map((item) => `${item.id}\n${string(item.label)}`).join('\n'),
        () => measure(),
        { defer: true },
    );

    const Listed = component((p: { items: readonly ToolbarItem[] }) => (
        <div data-part="more">
            {p.items.map((item) =>
                isToggle(item) ? (
                    <ToggleButton
                        label={item.label}
                        icon={item.icon}
                        disabled={item.disabled}
                        value={item.pressed}
                        onChange={item.onChange}
                    />
                ) : (
                    <Button
                        label={item.label}
                        icon={item.icon}
                        disabled={item.disabled}
                        onPress={() => {
                            setMoreOpen(false);
                            return item.onPress();
                        }}
                    />
                ),
            )}
        </div>
    ));

    return (
        <Standalone state={control} kit="toolbar">
            <div ref={(element: HTMLElement) => (box = element)} data-part="row">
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
                        item: (id: string | number) =>
                            String(id) === MORE ? (
                                <More open={moreOpen()} button={(element) => (more = element)} />
                            ) : (
                                <Show when={byId().get(String(id))}>{(item) => <Tool item={item()} />}</Show>
                            ),
                        onPress: (effect: { item: string | number }) => {
                            if (String(effect.item) === MORE) {
                                setMoreOpen(!moreOpen());
                                return;
                            }
                            const item = byId().get(String(effect.item));
                            if (item === undefined || isToggle(item) || control.busy()) return;
                            run(item.onPress());
                        },
                        // A press flips one toggle; the list given is every toggle pressed after it.
                        onPressedChange: held(control, (next: readonly (string | number)[]) => {
                            const now = new Set(next.map(String));
                            const flipped = inRow().find((item) => isToggle(item) && now.has(item.id) !== item.pressed);
                            return flipped === undefined || !isToggle(flipped)
                                ? undefined
                                : flipped.onChange(now.has(flipped.id));
                        }),
                    }}
                />
            </div>
            <Show when={moreOpen() && more !== undefined ? more : undefined}>
                {(anchor) => (
                    <Popover title={MORE_LABEL} anchor={anchorOf(anchor())} onClose={() => setMoreOpen(false)}>
                        {Listed({ items: over() })}
                    </Popover>
                )}
            </Show>
        </Standalone>
    );
}

// Sets attributes on the toolbar's button around a tool, which interact draws without them; give the result the
// tool's element as its ref. Values: each attribute's, undefined to leave it off.
function onButton(attributes: () => Record<string, string | undefined>): (tool: HTMLElement) => void {
    let tool: HTMLElement | undefined;
    createEffect(attributes, (now) => {
        const button = tool?.closest('button');
        if (!button) return;
        for (const [name, value] of Object.entries(now)) {
            if (value === undefined) button.removeAttribute(name);
            else button.setAttribute(name, value);
        }
    });
    return (element) => (tool = element);
}

function More(props: { open: boolean; button: (element: HTMLElement) => void }): JSX.Element {
    const ref = onButton(() => ({ 'aria-haspopup': 'dialog', 'aria-expanded': props.open ? 'true' : 'false' }));
    return (
        <span
            data-tool={MORE}
            data-icon-only=""
            ref={(element: HTMLElement) => {
                ref(element);
                queueMicrotask(() => {
                    const button = element.closest('button');
                    if (button) props.button(button);
                });
            }}
        >
            <Icon name="more" />
            <span data-part="label" data-hidden="">
                <TextView text={MORE_LABEL} />
            </span>
            <span data-part="tooltip" aria-hidden="true">
                <TextView text={MORE_LABEL} />
            </span>
        </span>
    );
}

// A tool's content: its sample, else its icon, and its label, which names it; drawn only as a tooltip when the tool is
// icon-only or shows a sample.
function Tool(props: { item: ToolbarItem }): JSX.Element {
    const hidden = () => props.item.iconOnly === true || props.item.sample !== undefined;
    const description = createUniqueId();
    // interact sets a toggle's aria-pressed.
    const ref = onButton(() => {
        const item = props.item;
        const expanded = isToggle(item) ? undefined : (item as Action).expanded;
        return {
            'aria-expanded': expanded === undefined ? undefined : String(expanded),
            'aria-describedby': item.description === undefined ? undefined : description,
        };
    });
    return (
        <span
            data-tool={props.item.id}
            data-icon-only={hidden() ? '' : undefined}
            data-pressed={props.item.pressed === true ? '' : undefined}
            ref={ref}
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
            <Show when={props.item.description}>
                {(said) => (
                    <span id={description} hidden>
                        <TextView text={said()} />
                    </span>
                )}
            </Show>
        </span>
    );
}
