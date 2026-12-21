import { For, Show, createMemo, untrack } from 'solid-js';
import { createSelect } from '@pterror/interact-solid/2/select';
import type { Headless } from '@pterror/interact-solid/ready';
import type { JSX } from '@solidjs/web';
import { held } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { Icon } from './icons.tsx';
import { TextView, useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { SelectProps } from './api.ts';

export type { SelectOption } from './api.ts';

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

/**
 * One of a closed, short set, options of a group listed under its heading. An option's sample and help show in the
 * list, and the chosen one's help under the field; the label names the option, so the sample is hidden from assistive
 * technology.
 */
export function Select(props: SelectProps): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    // In a memo, so an option's sample is drawn in the component, not in the tracked effect that reads the items.
    const given = createMemo(() => props.options);
    const optionOf = (value: string) => given().find((option) => option.value === value);
    const labels = createMemo(() => Object.fromEntries(given().map((option) => [option.value, string(option.label)])));
    // interact keys a group by a string: its heading as the locale words it.
    const groups = createMemo(() =>
        Object.fromEntries(
            given().flatMap((option) => (option.group === undefined ? [] : [[option.value, string(option.group)]])),
        ),
    );
    const groupLabels = createMemo(() => Object.fromEntries(Object.values(groups()).map((group) => [group, group])));
    // `onValueChange` is read by name, so the generated props type doesn't list it.
    const options = {
        get outside() {
            return control.outside();
        },
        get label() {
            return control.name() ?? null;
        },
        get items() {
            return given().map((option) => option.value);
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
    // The listbox holds options and groups, a group its header and then its options (interact's listbox-groups.js).
    const isGroup = (part: Part) => part.role === 'group';
    const listed = createMemo(() => partsIn(list()));
    const optionParts = createMemo(
        () =>
            new Map(
                listed()
                    .flatMap((part) => (isGroup(part) ? partsIn(part).slice(1) : [part]))
                    .map((part) => [itemIn(part) ?? '', part]),
            ),
    );
    // Keyed by identity, so a new view redraws no option or group that is still there.
    const keyOf = (part: Part) => (isGroup(part) ? `group:${String(part.item)}` : `option:${itemIn(part) ?? ''}`);
    const listedKeys = createMemo(() => listed().map(keyOf));
    const listedByKey = createMemo(() => new Map(listed().map((part) => [keyOf(part), part])));
    const textIn = (part: Part) =>
        (part.content as readonly ({ text: string } | object)[]).map((one) => ('text' in one ? one.text : '')).join('');
    const Option = (p: { value: string }) => (
        <span {...select.propsOf(optionParts().get(p.value)!)}>
            <Show when={optionOf(p.value)?.sample}>
                {(sample) => (
                    <span data-part="option-sample" aria-hidden="true">
                        {drawChild(sample())}
                    </span>
                )}
            </Show>
            <span data-part="option-label">{labelOf(p.value)}</span>
            <Show when={optionOf(p.value)?.help}>
                {(help) => (
                    <span data-part="option-help">
                        <TextView text={help()} />
                    </span>
                )}
            </Show>
        </span>
    );
    const Group = (p: { part: Part }) => {
        const inside = () => partsIn(listedByKey().get(keyOf(p.part)) ?? p.part);
        return (
            <span {...select.propsOf(p.part)}>
                <span {...select.propsOf(inside()[0]!)}>{textIn(inside()[0]!)}</span>
                <For
                    each={inside()
                        .slice(1)
                        .map((part) => itemIn(part) ?? '')}
                >
                    {(value) => <Option value={value} />}
                </For>
            </span>
        );
    };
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
                    <For each={listedKeys()}>
                        {(key) => {
                            const part = listedByKey().get(key)!;
                            return isGroup(part) ? <Group part={part} /> : <Option value={itemIn(part) ?? ''} />;
                        }}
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
