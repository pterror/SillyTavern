import { Show, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { FullListbox } from '@pterror/interact-solid/2/full-listbox';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { held, sent } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { TextField } from './text-field.tsx';

type Interval = Readonly<{ selected: boolean; from: string | number | null; to: string | number | null }>;

/** The items an interval list selects: each item takes the state of the last interval over it. */
export function selectedIn(items: readonly string[], intervals: readonly Interval[]): string[] {
    const rank = new Map(items.map((item, at) => [item, at]));
    const states: boolean[] = items.map(() => false);
    for (const interval of intervals) {
        const from = interval.from === null ? 0 : (rank.get(String(interval.from)) ?? 0);
        const to = interval.to === null ? items.length - 1 : (rank.get(String(interval.to)) ?? -1);
        for (let at = from; at <= to; at += 1) states[at] = interval.selected;
    }
    return items.filter((_, at) => states[at] === true);
}

/** Splits typed text into entries: commas and line breaks separate them. */
export const entriesIn = (typed: string): string[] =>
    typed
        .split(/[,\n]/)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '');

/**
 * A list of short texts (tags, keys): added by typing (a comma or a line break separates them), removed, reordered by
 * Alt+arrows or by drag. Each text is in the list once.
 */
export function ChipsField(props: {
    label?: Text | undefined;
    value: readonly string[];
    disabled?: boolean | undefined;
    onChange: OnChange<readonly string[]>;
}): JSX.Element {
    const control = useControl(props);
    const items = createMemo(() => [...new Set(props.value)]);
    const [selected, setSelected] = createSignal<readonly Interval[]>([]);
    // What the add field shows: cleared once what was typed is added.
    const [typing, setTyping] = createSignal('');
    const chosen = createMemo(() => selectedIn(items(), selected()));
    const add = (typed: string) => {
        const next = [...new Set([...items(), ...entriesIn(typed)])];
        if (next.length === items().length) return undefined;
        return props.onChange(next);
    };
    const remove = () => {
        const gone = new Set(chosen());
        setSelected([]);
        sent(control, props.onChange(items().filter((item) => !gone.has(item))), () => undefined);
    };
    return (
        <Standalone state={control} kit="chips-field">
            <FullListbox
                {...{
                    get items() {
                        return items();
                    },
                    get itemLabels() {
                        return Object.fromEntries(items().map((item) => [item, item]));
                    },
                    get selected() {
                        return selected();
                    },
                    get label() {
                        return control.name() ?? null;
                    },
                    get outside() {
                        return control.outside();
                    },
                    get rows() {
                        return Math.max(1, Math.min(items().length, 8));
                    },
                    onItemsChange: held(control, (next: readonly (string | number)[]) =>
                        props.onChange(next.map(String)),
                    ),
                    onSelectedChange: (next: readonly Interval[]) => {
                        setSelected(next);
                    },
                }}
            />
            <Show when={chosen().length > 0}>
                <Button label={text`Remove ${chosen().length}`} icon="delete" onPress={remove} />
            </Show>
            <TextField
                label={text`Add`}
                value={typing()}
                disabled={props.disabled}
                onChange={(typed) => {
                    setTyping(typed);
                    const until = Promise.resolve(add(typed));
                    void until.then(() => setTyping(''));
                    return until;
                }}
            />
        </Standalone>
    );
}
