import type { JSX } from '@solidjs/web';
import { Switch as InteractSwitch } from '@pterror/interact-solid/2/switch';
import type { Text } from '@st/protocol/text';
import { Standalone, useControl } from './field.tsx';
import { held } from './change.ts';
import type { OnChange } from './change.ts';

/** An on/off that takes effect at once. */
export function Switch(props: {
    label?: Text | undefined;
    value: boolean;
    disabled?: boolean | undefined;
    onChange: OnChange<boolean>;
}): JSX.Element {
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
