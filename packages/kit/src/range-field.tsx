import { createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Slider } from '@pterror/interact-solid/2/slider';
import { sent } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { NumberEntry } from './number-field.tsx';
import type { RangeFieldProps } from './api.ts';

/**
 * A bounded number: a slider and a number entry on one value. The slider sends its value once it is let go, telling
 * `onPreview` each value it moves through meanwhile.
 */
export function RangeField(props: RangeFieldProps): JSX.Element {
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
                        props.onPreview?.(next);
                    },
                    onValueCommit: () => {
                        if (moved === null) return;
                        props.onPreview?.(null);
                        send(moved);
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
