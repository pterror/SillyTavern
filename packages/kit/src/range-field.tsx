import type { JSX } from '@solidjs/web';
import { Slider } from '@pterror/interact-solid/2/slider';
import { drafted } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { NumberEntry } from './number-field.tsx';
import type { RangeFieldProps } from './api.ts';

/**
 * A bounded number: a slider and a number entry on one value. The slider sends its value once it is let go, telling
 * `onPreview` each value it moves through meanwhile.
 */
export function RangeField(props: RangeFieldProps): JSX.Element {
    const control = useControl(props);
    const draft = drafted(control, () => props.value);
    // The slider commits in the batch that moved it, where draft.value() still reads the value before the move.
    let moved: number | null = null;
    const send = (next: number) => {
        draft.send(next, props.onChange);
    };
    return (
        <Standalone state={control} kit="range-field">
            <Slider
                {...{
                    get value() {
                        return draft.value();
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
                        draft.set(next);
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
                value={draft.value()}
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
