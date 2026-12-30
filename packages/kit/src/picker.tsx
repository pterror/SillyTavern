import { Show, createEffect, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Combobox } from '@pterror/interact-solid/2/combobox';
import { comboboxBindings } from '@pterror/interact-widgets';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held } from './change.ts';
import { ChipList } from './chips.tsx';
import { Standalone, failureOf, useControl } from './field.tsx';
import { Look } from './name.tsx';
import { MenuButton } from './menu-button.tsx';
import { Status } from './status.tsx';
import { TextView, useTextString } from './text.tsx';
import type { PickerOption, PickerProps } from './api.ts';

export type { PickerOption, PickerSource } from './api.ts';

// `options`: what to show meanwhile; a search keeps the last answer's while it asks again.
type Loaded =
    | { readonly state: 'loading'; readonly options: readonly PickerOption[] }
    | { readonly state: 'failed'; readonly why: Text; readonly options: readonly PickerOption[] }
    | { readonly state: 'ready'; readonly options: readonly PickerOption[] };

const ROW_HEIGHT = 32;
// As a list button's: a click on the field shows the options too, not only typing or a key.
const BINDINGS = [
    {
        ...comboboxBindings,
        bindings: [
            {
                anyModifiers: false,
                command: 'show',
                id: 'click',
                keys: [],
                mouse: ['Click:up'],
                pad: [],
                typing: false,
                unless: ['open'],
                when: [],
            },
            ...comboboxBindings.bindings,
        ],
    },
] as const;
// The id of the option standing for what is typed; no option's id holds a NUL.
const TYPED = '\u0000typed';
// What the person typed, and a value no option has, are theirs: drawn as data, never translated.
const theirs = (typed: string): Text => text`${typed as Data}`;

/**
 * One or several of an open or large set: what is typed searches it, and the list is windowed, so 10 000 options cost
 * what 10 do. `options` may be a load, shown loading and, if it fails, failed with a retry. `multiple` shows the
 * chosen options as chips before the field; Backspace in the empty field takes the last one off. A value no option has
 * is drawn as its own text.
 */
export function Picker(props: PickerProps): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const [attempt, setAttempt] = createSignal(0);
    const [load, setLoad] = createSignal<Loaded>({ state: 'loading', options: [] });
    const [query, setQuery] = createSignal('');
    const searched = () => {
        const source = props.options;
        return 'search' in source ? source.search : undefined;
    };
    let asked = 0;
    createEffect(
        () => {
            attempt();
            const source = props.options;
            if (typeof source === 'function') return () => source();
            if ('search' in source) {
                const now = query();
                return () => source.search(now);
            }
            return undefined;
        },
        (ask) => {
            if (ask === undefined) return;
            const current = ++asked;
            setLoad((was) => ({ state: 'loading', options: was.options }));
            ask().then(
                (options) => {
                    if (current === asked) setLoad({ state: 'ready', options });
                },
                (reason: unknown) => {
                    if (current === asked)
                        setLoad((was) => ({ state: 'failed', why: failureOf(reason), options: was.options }));
                },
            );
        },
    );
    const loaded = createMemo((): Loaded => {
        const source = props.options;
        return Array.isArray(source) ? { state: 'ready', options: source } : load();
    });
    const failed = () => {
        const now = loaded();
        return now.state === 'failed' ? now.why : undefined;
    };
    const options = createMemo(() => loaded().options);
    const typed = createMemo(() => {
        const trimmed = query().trim();
        if (props.onTyped === undefined || trimmed === '') return null;
        // An option named as typed, but for case and accents, is what was meant: no "Use" for it.
        const same = (label: string) => label.localeCompare(trimmed, undefined, { sensitivity: 'base' }) === 0;
        return options().some((option) => same(string(option.label))) ? null : trimmed;
    });
    const chosen = (): readonly string[] =>
        props.multiple === true ? props.value : props.value === null ? [] : [props.value];
    const byId = createMemo(() => new Map(options().map((option) => [option.id, option])));
    // The chosen value no option has, as one of its own, so the field shows it.
    // Options chosen once stay known, so a search that no longer finds them still names them.
    const known = new Map<string, PickerOption>();
    const unlisted = createMemo((): PickerOption[] => {
        for (const option of options()) known.set(option.id, option);
        const value = props.multiple === true ? null : props.value;
        return value === null || byId().has(value) ? [] : [known.get(value) ?? { id: value, label: theirs(value) }];
    });
    const shown = createMemo((): readonly PickerOption[] => {
        const now = typed();
        const offered = [...unlisted(), ...options()];
        return now === null ? offered : [...offered, { id: TYPED, label: text`Use “${theirs(now)}”` }];
    });
    const labels = createMemo(() => Object.fromEntries(shown().map((option) => [option.id, string(option.label)])));
    const groups = createMemo(() =>
        Object.fromEntries(
            shown().flatMap((option) => (option.group === undefined ? [] : [[option.id, string(option.group)]])),
        ),
    );
    const groupLabels = createMemo(() => Object.fromEntries(Object.values(groups()).map((group) => [group, group])));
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
    const optionOf = (id: string): PickerOption =>
        shown().find((option) => option.id === id) ?? known.get(id) ?? { id, label: theirs(id) };
    const labelOf = (id: string) => optionOf(id).label;
    const removeLast = (event: KeyboardEvent) => {
        if (event.key !== 'Backspace' || props.multiple !== true || event.defaultPrevented) return;
        const field = event.target;
        const last = props.value.at(-1);
        if (!(field instanceof HTMLInputElement) || field.value !== '' || last === undefined) return;
        event.preventDefault();
        const until = remove(last);
        if (until !== undefined) control.settle(until);
    };
    // Entering the field selects the chosen option's name, so typing searches in its place instead of adding to it. A
    // press puts the caret after focus has moved, so it selects again on the click that entered the field.
    let entered = false;
    const selectChosen = (event: Event) => {
        if (props.multiple !== true && event.target instanceof HTMLInputElement) event.target.select();
    };
    const Label = (p: { id: string }) => (
        <Show when={optionOf(p.id).look} fallback={<TextView text={labelOf(p.id)} />}>
            {(thing) => (
                <Look thing={thing()}>
                    <TextView text={labelOf(p.id)} />
                </Look>
            )}
        </Show>
    );
    return (
        <Standalone state={control} kit="picker">
            <Show when={props.multiple === true && chosen().length > 0}>
                <ChipList
                    ids={chosen()}
                    label={labelOf}
                    look={(id) => optionOf(id).look}
                    end={(id) => (
                        <>
                            <Show when={props.chipMenu?.(id)}>
                                {(menu) => (
                                    <MenuButton label={menu().label} icon={menu().icon} iconOnly items={menu().items} />
                                )}
                            </Show>
                            <Button
                                label={text`Remove ${labelOf(id)}`}
                                icon="clear"
                                iconOnly
                                onPress={() => remove(id)}
                            />
                        </>
                    )}
                />
            </Show>
            <span
                data-part="entry"
                onKeyDown={removeLast}
                onPointerDown={(event) => (entered = event.target !== document.activeElement)}
                onFocusIn={selectChosen}
                onClick={(event) => {
                    if (entered) selectChosen(event);
                    entered = false;
                }}
            >
                <Combobox
                    bindings={BINDINGS}
                    {...{
                        get items() {
                            return items();
                        },
                        get itemLabels() {
                            return labels();
                        },
                        // interact keys a group by a string: its heading as the locale words it.
                        get itemGroups() {
                            return groups();
                        },
                        get groupLabels() {
                            return groupLabels();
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
                            return props.disabled === true || (searched() === undefined && loaded().state !== 'ready');
                        },
                        get invalid() {
                            return control.failure() !== null;
                        },
                        item: (id: string | number) => <Label id={String(id)} />,
                        onQuery: (effect: { query: string }) => setQuery(effect.query),
                        onValueChange: held(control, (id: string | number | null) =>
                            id === null ? undefined : choose(String(id)),
                        ),
                    }}
                />
            </span>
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
