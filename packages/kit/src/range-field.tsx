import { createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Slider } from '@pterror/interact-solid/2/slider';
import type { Text } from '@st/protocol/text';
import { sent } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { NumberEntry } from './number-field.tsx';

/** A bounded number: a slider and a number entry on one value. The slider sends its value once it is let go. */
export function RangeField(props: {
    label?: Text | undefined;
    value: number;
    min: number;
    max: number;
    step: number;
    disabled?: boolean | undefined;
    onChange: OnChange<number>;
}): JSX.Element {
    const control = useControl(props);
    const [draft, setDraft] = createSignal(() => props.value);
    // The slider commits in the batch that moved it, where draft() still reads the value before the move.
    let moved: number | null = null;
    const send = (next: number) => {
        setDraft(next);
        if (next !== props.value) sent(control, props.onChange(next), () => setDraft(props.value));
    };
    return (
        <Standalone state={control} kit="range-field">
            <Slider
                {...{
                    get value() {
                        return draft();
                    },
                    get min() {
                        return props.min;
                    },
                    get max() {
                        return props.max;
                    },
                    get step() {
                        return props.step;
                    },
                    get label() {
                        return control.name() ?? null;
                    },
                    get outside() {
                        return control.outside();
                    },
                    get disabled() {
                        return props.disabled === true;
                    },
                    onValueChange: (next: number) => {
                        moved = next;
                        setDraft(next);
                    },
                    onValueCommit: () => {
                        if (moved !== null) send(moved);
                        moved = null;
                    },
                }}
            />
            <NumberEntry
                value={draft()}
                min={props.min}
                max={props.max}
                step={props.step}
                disabled={props.disabled}
                control={control}
                onChange={(next) => {
                    send(next);
                    return undefined;
                }}
            />
        </Standalone>
    );
}
