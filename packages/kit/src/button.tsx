import { Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Button as InteractButton } from '@pterror/interact-solid/2/button';
import type { Text } from '@st/protocol/text';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import { TextView, useKit, useTextString } from './text.tsx';

export type Tone = 'normal' | 'primary' | 'danger';

export type ButtonProps = {
    /** Always given: an icon-only button's accessible name and tooltip. */
    label?: Text | undefined;
    icon?: IconName | undefined;
    iconOnly?: boolean | undefined;
    tone?: Tone | undefined;
    disabled?: boolean | undefined;
    /** While its promise runs the button is busy and ignores presses; a rejection shows as a note at the button. */
    onPress?: (() => PromiseLike<unknown> | void) | undefined;
    /** Draws a registered command instead: its label, icon and keys, and runs it. */
    command?: string | undefined;
};

type Settled = ReturnType<typeof createSettle>;

/** `state`, inside the kit: whose running and failing the button shows, when that isn't only its own press's. */
export function Button(props: ButtonProps & { state?: Settled | undefined }): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    const command = createMemo(() => (props.command === undefined ? undefined : kit.command(props.command)));
    const label = (): Text | undefined => command()?.label ?? props.label;
    const icon = () => command()?.icon ?? props.icon;
    const keys = () => (props.command === undefined ? undefined : kit.keys(props.command));
    const control = props.state ?? createSettle();
    const press = () => {
        if (control.busy()) return;
        const until = command()?.run() ?? props.onPress?.();
        if (until !== undefined) control.settle(until);
    };
    return (
        <Standalone state={control} kit="button">
            <span
                data-tone={props.tone ?? 'normal'}
                data-command={props.command}
                data-icon-only={props.iconOnly === true ? '' : undefined}
                data-busy={control.busy() ? '' : undefined}
            >
                <InteractButton
                    {...{
                        get label() {
                            return label() === undefined ? null : string(label()!);
                        },
                        get disabled() {
                            return props.disabled === true || (props.command !== undefined && command() === undefined);
                        },
                        onPress: press,
                    }}
                >
                    <Show when={control.busy() ? 'busy' : icon()}>{(name) => <Icon name={name()} />}</Show>
                    <Show when={props.iconOnly !== true && label()}>
                        {(shown) => (
                            <span data-part="label">
                                <TextView text={shown()} />
                            </span>
                        )}
                    </Show>
                    <Show when={keys()}>{(shown) => <kbd data-part="keys">{shown()}</kbd>}</Show>
                </InteractButton>
                <Show when={props.iconOnly === true && label()}>
                    {(shown) => (
                        <span data-part="tooltip" aria-hidden="true">
                            <TextView text={shown()} />
                        </span>
                    )}
                </Show>
            </span>
        </Standalone>
    );
}
