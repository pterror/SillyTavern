import { Show, createEffect, createMemo, createSignal, createUniqueId, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Toolbar as InteractToolbar } from '@pterror/interact-solid/2/toolbar';
import { text } from '@st/protocol/text';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { idOf } from './reference.ts';
import { TextView, useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { ToolbarItem, ToolbarProps } from './api.ts';

type Toggle = Extract<ToolbarItem, { onChange: unknown }>;
type Action = Exclude<ToolbarItem, Toggle>;
const isToggle = (item: ToolbarItem): item is Toggle => item.onChange !== undefined;
const isDisclosure = (item: ToolbarItem): item is Action => !isToggle(item) && item.expanded !== undefined;

// Not an id an app gives: theirs name their tools.
const MORE = 'kit:more';
const MORE_LABEL = text`More`;

// The one tool of `items` whose membership in `now` differs from `was`.
const flippedIn = (
    items: readonly ToolbarItem[],
    now: readonly (string | number)[],
    was: (item: ToolbarItem) => boolean,
) => {
    const set = new Set(now.map(String));
    return items.find((item) => set.has(item.id) !== was(item));
};

/**
 * A row of tools, one stop in the tab order, the arrows moving among them (interact's toolbar). A press runs the
 * tool's `onPress`, or asks a toggle's `onChange` for its other state; a disclosure is interact's, its press its
 * `onPress`. While the promise runs the toolbar is busy, and a rejection shows as a note at it. Tools past its width
 * are the items of a trailing "More" menu button tool, a toggle as a checkbox item.
 */
export function Toolbar(props: ToolbarProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    // How many tools the row shows; null: all of them.
    const [fit, setFit] = createSignal<number | null>(null);
    const inRow = createMemo(() => {
        const n = fit();
        return n === null ? props.items : props.items.slice(0, n);
    });
    const over = createMemo(() => {
        const n = fit();
        return n === null ? [] : props.items.slice(n);
    });
    const byId = createMemo(() => new Map(props.items.map((item) => [item.id, item])));
    // interact takes a new list or map as a change of the toolbar, which closes its menu: each changes only by content.
    const stable = <T,>(compute: () => T) =>
        createMemo(compute, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
    const idsOf = (items: readonly ToolbarItem[], which: (item: ToolbarItem) => boolean) =>
        items.filter(which).map((item) => item.id);
    const ids = stable(() => [...inRow().map((item) => item.id), ...(over().length > 0 ? [MORE] : [])]);
    const labels = stable(() => ({
        ...Object.fromEntries(props.items.map((item) => [item.id, string(item.label)])),
        [MORE]: string(MORE_LABEL),
    }));
    const toggles = stable(() => idsOf(inRow(), isToggle));
    const pressed = stable(() => idsOf(inRow(), (item) => isToggle(item) && item.pressed));
    const disclosures = stable(() => idsOf(inRow(), isDisclosure));
    const expanded = stable(() => idsOf(inRow(), (item) => isDisclosure(item) && item.expanded === true));
    const controls = stable(() =>
        Object.fromEntries(
            inRow().flatMap((item) => {
                const id = isDisclosure(item) ? idOf(item.controls) : undefined;
                return id === undefined ? [] : [[item.id, id]];
            }),
        ),
    );
    const submenus = stable(() => (over().length > 0 ? { [MORE]: over().map((item) => item.id) } : {}));
    const itemKinds = stable(() =>
        Object.fromEntries(over().map((item) => [item.id, isToggle(item) ? 'checkbox' : 'item'])),
    );
    const checked = stable(() => idsOf(over(), (item) => isToggle(item) && item.pressed));
    const disabled = stable(() => idsOf(props.items, (item) => item.disabled === true));
    const run = (until: PromiseLike<unknown> | void) => {
        if (until !== undefined) control.settle(until);
    };
    const press = (id: string | number) => {
        const item = byId().get(String(id));
        if (item === undefined || isToggle(item) || control.busy()) return;
        run(item.onPress());
    };

    let box: HTMLElement | undefined;
    const buttonsOf = (row: Element) => [...row.querySelectorAll(':scope > button')];
    // Draws every tool, then keeps those whose end, with a More tool after it, is within the row.
    const measure = () => {
        const row = box?.querySelector('[role=toolbar]');
        if (!row) return;
        setFit(null);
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
    // Measuring draws every tool again, closing the More menu: only a change of what the row holds does it.
    const shown = createMemo(() => props.items.map((item) => `${item.id}\n${string(item.label)}`).join('\n'));
    createEffect(shown, () => measure(), { defer: true });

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
                        get disclosures() {
                            return disclosures();
                        },
                        get expanded() {
                            return expanded();
                        },
                        get controls() {
                            return controls();
                        },
                        get submenus() {
                            return submenus();
                        },
                        get itemKinds() {
                            return itemKinds();
                        },
                        get checked() {
                            return checked();
                        },
                        get disabledItems() {
                            return disabled();
                        },
                        get label() {
                            return string(props.label);
                        },
                        item: (id: string | number) =>
                            String(id) === MORE ? (
                                <MoreTool />
                            ) : (
                                <Show when={byId().get(String(id))}>
                                    {(item) => (
                                        <Show
                                            when={over().some((each) => each.id === item().id)}
                                            fallback={<Tool item={item()} />}
                                        >
                                            <MenuEntry item={item()} />
                                        </Show>
                                    )}
                                </Show>
                            ),
                        onPress: (effect: { item: string | number }) => {
                            press(effect.item);
                        },
                        onAction: (effect: { item: string | number }) => {
                            press(effect.item);
                        },
                        // A press flips one tool; the list given is every one pressed, expanded or checked after it.
                        onPressedChange: held(control, (next: readonly (string | number)[]) => {
                            const flipped = flippedIn(inRow(), next, (item) => isToggle(item) && item.pressed);
                            return flipped === undefined || !isToggle(flipped)
                                ? undefined
                                : flipped.onChange(!flipped.pressed);
                        }),
                        onCheckedChange: held(control, (next: readonly (string | number)[]) => {
                            const flipped = flippedIn(over(), next, (item) => isToggle(item) && item.pressed);
                            return flipped === undefined || !isToggle(flipped)
                                ? undefined
                                : flipped.onChange(!flipped.pressed);
                        }),
                        onExpandedChange: held(control, (next: readonly (string | number)[]) => {
                            const flipped = flippedIn(
                                inRow(),
                                next,
                                (item) => isDisclosure(item) && item.expanded === true,
                            );
                            return flipped === undefined || isToggle(flipped) || control.busy()
                                ? undefined
                                : flipped.onPress();
                        }),
                    }}
                />
            </div>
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

function MoreTool(): JSX.Element {
    return (
        <span data-tool={MORE} data-icon-only="">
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

// A tool listed in the More menu: its icon and label.
function MenuEntry(props: { item: ToolbarItem }): JSX.Element {
    return (
        <span data-part="entry">
            <Show when={props.item.icon}>{(name) => <Icon name={name()} />}</Show>
            <TextView text={props.item.label} />
        </span>
    );
}

// A tool's content: its sample, else its icon, and its label, which names it; drawn only as a tooltip when the tool is
// icon-only or shows a sample.
function Tool(props: { item: ToolbarItem }): JSX.Element {
    const hidden = () => props.item.iconOnly === true || props.item.sample !== undefined;
    const description = createUniqueId();
    // interact draws the pressed, expanded and menu states; a description is the app's.
    const ref = onButton(() => ({
        'aria-describedby': props.item.description === undefined ? undefined : description,
    }));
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
