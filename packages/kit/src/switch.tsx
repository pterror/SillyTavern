import type { JSX } from '@solidjs/web';
import { Switch as InteractSwitch } from '@pterror/interact-solid/2/switch';
import { Standalone, useControl } from './field.tsx';
import { held } from './change.ts';
import type { SwitchProps } from './api.ts';

/** An on/off that takes effect at once. */
export function Switch(props: SwitchProps): JSX.Element {
    const control = useControl(props);
    return (
        <Standalone state={control} kit="switch">
            <InteractSwitch
                {...{
                    get checked() {
                        return props.value;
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
                    onCheckedChange: held(control, (next: boolean) => props.onChange(next)),
                }}
            />
        </Standalone>
    );
}
