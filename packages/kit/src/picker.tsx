import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Combobox } from '@pterror/interact-solid/2/combobox';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, failureOf, useControl } from './field.tsx';
import { Status } from './status.tsx';
import { TextView, useTextString } from './text.tsx';

export type PickerOption = { readonly id: string; readonly label: Text };

export type PickerSource = readonly PickerOption[] | (() => PromiseLike<readonly PickerOption[]>);

type Loaded =
    | { readonly state: 'loading' }
    | { readonly state: 'failed'; readonly why: Text }
    | { readonly state: 'ready'; readonly options: readonly PickerOption[] };

const ROW_HEIGHT = 32;

/**
 * One or several of an open or large set: what is typed searches it, and the list is windowed, so 10 000 options cost
 * what 10 do. `options` may be a load, shown loading and, if it fails, failed with a retry. `multiple` shows the
 * chosen options as chips before the field.
 */
export function Picker(
    props: {
        label?: Text | undefined;
        options: PickerSource;
        placeholder?: Text | undefined;
        disabled?: boolean | undefined;
    } & (
        | { multiple?: false | undefined; value: string | null; onChange: OnChange<string> }
        | { multiple: true; value: readonly string[]; onChange: OnChange<readonly string[]> }
    ),
): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const [attempt, setAttempt] = createSignal(0);
    const [load, setLoad] = createSignal<Loaded>({ state: 'loading' });
    createEffect(
        () => {
            attempt();
            const source = props.options;
            return typeof source === 'function' ? source : undefined;
        },
        (source) => {
            if (source === undefined) return;
            setLoad({ state: 'loading' });
            source().then(
                (options) => setLoad({ state: 'ready', options }),
                (reason: unknown) => setLoad({ state: 'failed', why: failureOf(reason) }),
            );
        },
    );
    const loaded = createMemo((): Loaded => {
        const source = props.options;
        return typeof source === 'function' ? load() : { state: 'ready', options: source };
    });
    const failed = () => {
        const now = loaded();
        return now.state === 'failed' ? now.why : undefined;
    };
    const options = createMemo(() => {
        const now = loaded();
        return now.state === 'ready' ? now.options : [];
    });
    const labels = createMemo(() => Object.fromEntries(options().map((option) => [option.id, string(option.label)])));
    const byId = createMemo(() => new Map(options().map((option) => [option.id, option])));
    const chosen = (): readonly string[] =>
        props.multiple === true ? props.value : props.value === null ? [] : [props.value];
    const items = createMemo(() => {
        const ids = options().map((option) => option.id);
        if (props.multiple !== true) return ids;
        const taken = new Set(props.value);
        return ids.filter((id) => !taken.has(id));
    });
    const choose = (id: string) => {
        if (props.multiple === true) return props.onChange([...props.value, id]);
        return props.onChange(id);
    };
    const remove = (id: string) => {
        if (props.multiple === true) return props.onChange(props.value.filter((each) => each !== id));
    };
    const labelOf = (id: string) => byId().get(id)?.label;
    return (
        <Standalone state={control} kit="picker">
            <Show when={props.multiple === true && chosen().length > 0}>
                <ul data-part="chips">
                    <For each={chosen()}>
                        {(id) => (
                            <li data-part="chip" data-item={id}>
                                <Show when={labelOf(id)}>{(label) => <TextView text={label()} />}</Show>
                                <Button
                                    label={text`Remove ${labelOf(id) ?? text`this`}`}
                                    icon="clear"
                                    iconOnly
                                    onPress={() => remove(id)}
                                />
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
            <Combobox
                {...{
                    get items() {
                        return items();
                    },
                    get itemLabels() {
                        return labels();
                    },
                    get value() {
                        return props.multiple === true ? null : props.value;
                    },
                    get rowHeight() {
                        return ROW_HEIGHT;
                    },
                    get label() {
                        return control.name() ?? null;
                    },
                    get outside() {
                        return control.outside();
                    },
                    get placeholder() {
                        return props.placeholder === undefined ? null : string(props.placeholder);
                    },
                    get disabled() {
                        return props.disabled === true || loaded().state !== 'ready';
                    },
                    get invalid() {
                        return control.failure() !== null;
                    },
                    item: (id: string | number) => (
                        <Show when={labelOf(String(id))}>{(label) => <TextView text={label()} />}</Show>
                    ),
                    onValueChange: held(control, (id: string | number | null) =>
                        id === null ? undefined : choose(String(id)),
                    ),
                }}
            />
            <Show when={loaded().state === 'loading'}>
                <Status tone="busy" text={text`Loading…`} />
            </Show>
            <Show when={failed()}>
                {(why) => (
                    <Status
                        tone="error"
                        text={why()}
                        action={{
                            label: text`Try again`,
                            onPress: () => {
                                setAttempt((n) => n + 1);
                            },
                        }}
                    />
                )}
            </Show>
        </Standalone>
    );
}
