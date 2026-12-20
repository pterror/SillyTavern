import { For, createMemo, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { createSelect } from '@pterror/interact-solid/2/select';
import type { Headless } from '@pterror/interact-solid/ready';

export type SelectOption = { value: string; label: string };

type Part = Parameters<Headless['propsOf']>[0];
type Change = { wait: (until: PromiseLike<unknown>) => void };

/** The parts a part holds, in order */
function partsIn(part: Part): readonly Part[] {
    return (part.content as readonly ({ part: Part } | object)[]).flatMap((child) =>
        'part' in child ? [child.part] : [],
    );
}

/** The item a part shows, if it holds one */
function itemIn(part: Part): string | undefined {
    const child = (part.content as readonly ({ item: string | number } | object)[]).find((each) => 'item' in each);
    return child === undefined ? undefined : String(child.item);
}

/**
 * interact's select with the app's styling. The trigger's id is `id`; `labelledBy` is the id of its visible label.
 * `onChange` may return a promise: the choice shows until it settles, and is refused if it rejects. A choice the app
 * neither returns a promise for nor takes into `value` is refused.
 */
export function Select(props: {
    id: string;
    label: string;
    labelledBy?: string | undefined;
    value: string;
    options: readonly SelectOption[];
    class?: string | undefined;
    disabled?: boolean | undefined;
    renderItem?: ((value: string) => JSX.Element) | undefined;
    onChange: (value: string) => PromiseLike<unknown> | void;
}) {
    // `onValueChange` is read by name, so the generated props type doesn't list it.
    const options = {
        get id() {
            return `${props.id}-select`;
        },
        get partIds() {
            return { trigger: props.id };
        },
        get outside() {
            return props.labelledBy === undefined ? {} : { label: props.labelledBy };
        },
        get label() {
            return props.label;
        },
        get items() {
            return props.options.map((option) => option.value);
        },
        get itemLabels() {
            return Object.fromEntries(props.options.map((option) => [option.value, option.label]));
        },
        get value() {
            return props.value;
        },
        get disabled() {
            return props.disabled === true;
        },
        onValueChange: (value: string | number | null, change: Change) => {
            if (value === null) return;
            const until = props.onChange(String(value));
            if (until !== undefined) change.wait(until);
        },
    };
    const select = createSelect(options);
    const shown = (value: string) =>
        props.renderItem === undefined
            ? (props.options.find((option) => option.value === value)?.label ?? '')
            : props.renderItem(value);
    // propsOf follows a part by its identity, so the first view's parts serve for every later view.
    const root = untrack(() => select.view().root);
    const [triggerPart, listPart] = partsIn(root);
    const parts = createMemo(() => partsIn(select.view().root));
    const chosen = createMemo(() => itemIn(parts()[0] ?? triggerPart!));
    const list = () => parts()[1] ?? listPart!;
    const optionParts = createMemo(() => new Map(partsIn(list()).map((part) => [itemIn(part) ?? '', part])));
    const optionIds = createMemo(() => [...optionParts().keys()]);
    return (
        <span {...select.propsOf(root)} class="st-select">
            <button
                {...select.propsOf(triggerPart!)}
                type="button"
                class={['st-select-trigger', props.class]}
                disabled={props.disabled === true}
                value={props.value}
            >
                <span class="st-select-value">{chosen() === undefined ? '' : shown(chosen()!)}</span>
                <span class="st-select-arrow fa-solid fa-chevron-down" aria-hidden="true" />
            </button>
            <span
                {...select.propsOf(listPart!)}
                class="st-floating st-select-popover"
                // A click on an option inside a wrapping <label> would otherwise activate the label's control.
                onClick={(event) => event.preventDefault()}
            >
                <span class="st-select-list">
                    <For each={optionIds()}>
                        {(value) => (
                            <span {...select.propsOf(optionParts().get(value)!)} class="st-select-option">
                                {shown(value)}
                            </span>
                        )}
                    </For>
                </span>
            </span>
            <span {...select.liveRegion} />
        </span>
    );
}
