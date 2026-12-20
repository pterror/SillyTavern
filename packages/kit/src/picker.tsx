import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Combobox } from '@pterror/interact-solid/2/combobox';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held } from './change.ts';
import { Standalone, failureOf, useControl } from './field.tsx';
import { Status } from './status.tsx';
import { TextView, useTextString } from './text.tsx';
import type { PickerOption, PickerProps } from './api.ts';

export type { PickerOption, PickerSource } from './api.ts';

type Loaded =
    | { readonly state: 'loading' }
    | { readonly state: 'failed'; readonly why: Text }
    | { readonly state: 'ready'; readonly options: readonly PickerOption[] };

const ROW_HEIGHT = 32;
// The id of the option standing for what is typed; no option's id holds a NUL.
const TYPED = '\u0000typed';
// What the person typed, and a value no option has, are theirs: drawn as data, never translated.
const theirs = (typed: string): Text => text`${typed as Data}`;

/**
 * One or several of an open or large set: what is typed searches it, and the list is windowed, so 10 000 options cost
 * what 10 do. `options` may be a load, shown loading and, if it fails, failed with a retry. `multiple` shows the
 * chosen options as chips before the field. A value no option has is drawn as its own text.
 */
export function Picker(props: PickerProps): JSX.Element {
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
    const [query, setQuery] = createSignal('');
    const typed = createMemo(() => {
        const trimmed = query().trim();
        if (props.onTyped === undefined || trimmed === '') return null;
        return options().some((option) => string(option.label) === trimmed) ? null : trimmed;
    });
    const chosen = (): readonly string[] =>
        props.multiple === true ? props.value : props.value === null ? [] : [props.value];
    const byId = createMemo(() => new Map(options().map((option) => [option.id, option])));
    // The chosen value no option has, as one of its own, so the field shows it.
    const unlisted = createMemo((): PickerOption[] => {
        const value = props.multiple === true ? null : props.value;
        return value === null || byId().has(value) ? [] : [{ id: value, label: theirs(value) }];
    });
    const shown = createMemo((): readonly PickerOption[] => {
        const now = typed();
        const offered = [...unlisted(), ...options()];
        return now === null ? offered : [...offered, { id: TYPED, label: text`Use “${theirs(now)}”` }];
    });
    const labels = createMemo(() => Object.fromEntries(shown().map((option) => [option.id, string(option.label)])));
    const items = createMemo(() => {
        const ids = shown().map((option) => option.id);
        if (props.multiple !== true) return ids;
        const taken = new Set(props.value);
        return ids.filter((id) => !taken.has(id));
    });
    const choose = (id: string) => {
        const now = typed();
        if (id === TYPED && now !== null) return props.onTyped?.(now);
        if (props.multiple === true) return props.onChange([...props.value, id]);
        return props.onChange(id);
    };
    const remove = (id: string) => {
        if (props.multiple === true) return props.onChange(props.value.filter((each) => each !== id));
    };
    const labelOf = (id: string) => shown().find((option) => option.id === id)?.label ?? theirs(id);
    return (
        <Standalone state={control} kit="picker">
            <Show when={props.multiple === true && chosen().length > 0}>
                <ul data-part="chips">
                    <For each={chosen()}>
                        {(id) => (
                            <li data-part="chip" data-item={id}>
                                <TextView text={labelOf(id)} />
                                <Button
                                    label={text`Remove ${labelOf(id)}`}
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
                    item: (id: string | number) => <TextView text={labelOf(String(id))} />,
                    onQuery: (effect: { query: string }) => setQuery(effect.query),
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
