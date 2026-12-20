import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { ToggleButton as InteractToggleButton } from '@pterror/interact-solid/2/toggle-button';
import { held } from './change.ts';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { TextView, useTextString } from './text.tsx';
import type { ToggleButtonProps } from './api.ts';

/** A pressed or unpressed tool (interact's toggle button); the new state shows until its promise settles. */
export function ToggleButton(props: ToggleButtonProps): JSX.Element {
    const string = useTextString();
    const control = createSettle();
    return (
        <Standalone state={control} kit="toggle-button">
            <span
                data-icon-only={props.iconOnly === true ? '' : undefined}
                data-pressed={props.value ? '' : undefined}
                data-busy={control.busy() ? '' : undefined}
            >
                <InteractToggleButton
                    {...{
                        get pressed() {
                            return props.value;
                        },
                        get label() {
                            return string(props.label);
                        },
                        get disabled() {
                            return props.disabled === true;
                        },
                        onPressedChange: held(control, (next: boolean) => props.onChange(next)),
                    }}
                >
                    <Show when={control.busy() ? 'busy' : props.icon}>{(name) => <Icon name={name()} />}</Show>
                    <Show when={props.iconOnly !== true}>
                        <span data-part="label">
                            <TextView text={props.label} />
                        </span>
                    </Show>
                </InteractToggleButton>
                <Show when={props.iconOnly === true}>
                    <span data-part="tooltip" aria-hidden="true">
                        <TextView text={props.label} />
                    </span>
                </Show>
            </span>
        </Standalone>
    );
}
