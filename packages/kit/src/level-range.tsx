import { createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { MultiThumbSlider } from '@pterror/interact-solid/2/multi-thumb-slider';
import type { Text } from '@st/protocol/text';
import { sent } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { TextView, useTextString } from './text.tsx';

export type Stop = { readonly id: string; readonly label: Text };

/** A range over named stops (the settings levels): two thumbs, sent once let go. */
export function LevelRange(props: {
    label?: Text | undefined;
    stops: readonly Stop[];
    value: readonly [string, string];
    disabled?: boolean | undefined;
    onChange: OnChange<readonly [string, string]>;
}): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const indexOf = (id: string) =>
        Math.max(
            0,
            props.stops.findIndex((stop) => stop.id === id),
        );
    const [draft, setDraft] = createSignal<readonly number[]>(() => props.value.map(indexOf));
    const idAt = (index: number | undefined) => props.stops[index ?? 0]?.id ?? '';
    const send = () => {
        const [from, to] = draft();
        const next = [idAt(from), idAt(to)] as const;
        if (next[0] === props.value[0] && next[1] === props.value[1]) return;
        sent(control, props.onChange(next), () => setDraft(props.value.map(indexOf)));
    };
    return (
        <Standalone state={control} kit="level-range">
            <MultiThumbSlider
                {...{
                    get value() {
                        return draft();
                    },
                    min: 0,
                    get max() {
                        return Math.max(0, props.stops.length - 1);
                    },
                    step: 1,
                    get label() {
                        return control.name() ?? null;
                    },
                    get outside() {
                        return control.outside();
                    },
                    get disabled() {
                        return props.disabled === true;
                    },
                    get implementations() {
                        return {
                            valueText: (value: number) => {
                                const stop = props.stops[value];
                                return stop === undefined ? '' : string(stop.label);
                            },
                        };
                    },
                    onValueChange: (next: readonly number[]) => {
                        setDraft(next);
                    },
                    onValueCommit: send,
                }}
            />
            <ol data-part="stops" aria-hidden="true">
                {props.stops.map((stop) => (
                    <li data-stop={stop.id}>
                        <TextView text={stop.label} />
                    </li>
                ))}
            </ol>
        </Standalone>
    );
}
