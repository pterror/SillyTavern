import { Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Button as InteractButton } from '@pterror/interact-solid/2/button';
import type { Text } from '@st/protocol/text';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { Look } from './name.tsx';
import { TextView, useKit, useTextString } from './text.tsx';
import { openPresses } from './where.ts';
import type { ButtonProps, Where } from './api.ts';

export type { ButtonProps, Tone } from './api.ts';

type Settled = ReturnType<typeof createSettle>;

/** `state`, inside the kit: whose running and failing the button shows, when that isn't only its own press's. */
export function Button(props: ButtonProps & { state?: Settled | undefined }): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    const command = createMemo(() => (props.command === undefined ? undefined : kit.command(props.command)));
    const label = (): Text | undefined => command()?.label ?? props.label;
    const icon = () => command()?.icon ?? props.icon;
    const keys = () => (props.command === undefined ? undefined : kit.keys(props.command));
    const disabled = () => props.disabled === true || (props.command !== undefined && command() === undefined);
    const control = props.state ?? createSettle();
    const press = (where: Where) => {
        if (control.busy()) return;
        const until =
            props.onOpen !== undefined
                ? props.onOpen(where)
                : props.onPress !== undefined
                  ? props.onPress()
                  : command()?.run();
        if (until !== undefined) control.settle(until);
    };
    // Set once the button is drawn; only a button with `onOpen` opens on a modified or middle click.
    let presses: { pressed: (opens: true) => void } | null = null;
    return (
        <Standalone state={control} kit="button">
            <span
                data-tone={props.tone ?? 'normal'}
                data-command={props.command}
                data-icon-only={props.iconOnly === true ? '' : undefined}
                data-busy={control.busy() ? '' : undefined}
                ref={(element: HTMLElement) => {
                    presses = openPresses(
                        element,
                        () => (props.onOpen === undefined || disabled() ? undefined : true),
                        (_opens, where) => press(where),
                    );
                }}
            >
                <InteractButton
                    {...{
                        get label() {
                            return label() === undefined ? null : string(label()!);
                        },
                        get disabled() {
                            return disabled();
                        },
                        onPress: () => {
                            if (presses !== null) presses.pressed(true);
                            else press('here');
                        },
                    }}
                >
                    <Show when={control.busy() ? 'busy' : icon()}>{(name) => <Icon name={name()} />}</Show>
                    <Show when={props.iconOnly !== true && label()}>
                        {(shown) => (
                            <span data-part="label">
                                <Show when={props.look} fallback={<TextView text={shown()} />}>
                                    {(thing) => (
                                        <Look thing={thing()}>
                                            <TextView text={shown()} />
                                        </Look>
                                    )}
                                </Show>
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
