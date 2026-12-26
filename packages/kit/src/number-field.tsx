import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Spinbutton } from '@pterror/interact-solid/2/spinbutton';
import { held } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { useKit } from './text.tsx';
import type { NumberFieldProps } from './api.ts';

/** A number, bounded where `min` and `max` are given, moved by `step`; written and read in the locale's digits. */
export function NumberField(props: NumberFieldProps): JSX.Element {
    const control = useControl(props);
    const entry = () => <NumberEntry {...props} control={control} />;
    return (
        <Standalone state={control} kit="number-field" onConfirm={props.onConfirm}>
            <Show when={props.fits} fallback={entry()}>
                <span data-part="fits" style={{ '--st-digits': String(props.max ?? 0).length }}>
                    {entry()}
                </span>
            </Show>
        </Standalone>
    );
}

export function NumberEntry(props: {
    value: number;
    min?: number | undefined;
    max?: number | undefined;
    step?: number | undefined;
    disabled?: boolean | undefined;
    control: ReturnType<typeof useControl>;
    onChange: OnChange<number>;
}): JSX.Element {
    const kit = useKit();
    const format = () => new Intl.NumberFormat(kit.locale, { maximumFractionDigits: 20, useGrouping: false });
    const decimal = () =>
        format()
            .formatToParts(1.5)
            .find((part) => part.type === 'decimal')?.value ?? '.';
    return (
        <Spinbutton
            {...{
                get value() {
                    return props.value;
                },
                get min() {
                    return props.min ?? null;
                },
                get max() {
                    return props.max ?? null;
                },
                get step() {
                    return props.step ?? 1;
                },
                get label() {
                    return props.control.name() ?? null;
                },
                get outside() {
                    return props.control.outside();
                },
                get disabled() {
                    return props.disabled === true;
                },
                get invalid() {
                    return props.control.failure() !== null;
                },
                get implementations() {
                    return {
                        format: (value: number) => format().format(value),
                        parse: (typed: string) => {
                            const number = Number(typed.trim().replace(decimal(), '.'));
                            return typed.trim() === '' || !Number.isFinite(number) ? null : number;
                        },
                    };
                },
                onValueChange: held(props.control, (next: number | null) =>
                    next === null ? undefined : props.onChange(next),
                ),
            }}
        />
    );
}
