import type { JSX } from '@solidjs/web';
import { Checkbox as InteractCheckbox } from '@pterror/interact-solid/2/checkbox';
import { held } from './change.ts';
import { createSettle } from './field.tsx';
import { TextView } from './text.tsx';
import type { CheckboxProps } from './api.ts';

/** An on/off that takes effect with what it is part of (a dialog's answer, "Remember my choice"), named by `label`. */
export function Checkbox(props: CheckboxProps): JSX.Element {
    const control = createSettle();
    return (
        <span data-kit="checkbox">
            <InteractCheckbox
                {...{
                    get checked() {
                        return props.value;
                    },
                    get disabled() {
                        return props.disabled === true;
                    },
                    onCheckedChange: held(control, (next: boolean | 'mixed') => props.onChange(next === true)),
                }}
            >
                <TextView text={props.label} />
            </InteractCheckbox>
        </span>
    );
}
