import { For, Show, createMemo, untrack } from 'solid-js';
import { createSelect } from '@pterror/interact-solid/2/select';
import type { Headless } from '@pterror/interact-solid/ready';
import type { JSX } from '@solidjs/web';
import type { Text } from '@st/protocol/text';
import { held } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { Icon } from './icons.tsx';
import { TextView, useTextString } from './text.tsx';

export type SelectOption = { readonly value: string; readonly label: Text; readonly help?: Text | undefined };

type Part = Parameters<Headless['propsOf']>[0];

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

/** One of a closed, short set. An option's help shows in the list, and the chosen one's under the field. */
export function Select(props: {
    label?: Text | undefined;
    value: string;
    options: readonly SelectOption[];
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
}): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const optionOf = (value: string) => props.options.find((option) => option.value === value);
    // `onValueChange` is read by name, so the generated props type doesn't list it.
    const options = {
        get outside() {
            return control.outside();
        },
        get label() {
            return control.name() ?? null;
        },
        get items() {
            return props.options.map((option) => option.value);
        },
        get itemLabels() {
            return Object.fromEntries(props.options.map((option) => [option.value, string(option.label)]));
        },
        get value() {
            return props.value;
        },
        get disabled() {
            return props.disabled === true;
        },
        onValueChange: held(control, (value: string | number | null) =>
            value === null ? undefined : props.onChange(String(value)),
        ),
    };
    const select = createSelect(options);
    // propsOf follows a part by its identity, so the first view's parts serve for every later view.
    const root = untrack(() => select.view().root);
    const [triggerPart, listPart] = partsIn(root);
    const parts = createMemo(() => partsIn(select.view().root));
    const chosen = createMemo(() => itemIn(parts()[0] ?? triggerPart!));
    const list = () => parts()[1] ?? listPart!;
    const optionParts = createMemo(() => new Map(partsIn(list()).map((part) => [itemIn(part) ?? '', part])));
    const optionIds = createMemo(() => [...optionParts().keys()]);
    const labelOf = (value: string | undefined) => {
        const option = value === undefined ? undefined : optionOf(value);
        return option === undefined ? null : <TextView text={option.label} />;
    };
    return (
        <Standalone state={control} kit="select">
            <span {...select.propsOf(root)}>
                <button {...select.propsOf(triggerPart!)} type="button" disabled={props.disabled === true}>
                    <span data-part="value">{labelOf(chosen())}</span>
                    <Icon name="down" />
                </button>
                <span {...select.propsOf(listPart!)}>
                    <For each={optionIds()}>
                        {(value) => (
                            <span {...select.propsOf(optionParts().get(value)!)}>
                                <span data-part="option-label">{labelOf(value)}</span>
                                <Show when={optionOf(value)?.help}>
                                    {(help) => (
                                        <span data-part="option-help">
                                            <TextView text={help()} />
                                        </span>
                                    )}
                                </Show>
                            </span>
                        )}
                    </For>
                </span>
                <span {...select.liveRegion} />
            </span>
            <Show when={optionOf(props.value)?.help}>
                {(help) => (
                    <span data-part="chosen-help">
                        <TextView text={help()} />
                    </span>
                )}
            </Show>
        </Standalone>
    );
}
