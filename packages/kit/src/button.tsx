import { Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Button as InteractButton } from '@pterror/interact-solid/2/button';
import type { Text } from '@st/protocol/text';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { Look } from './name.tsx';
import { useReach } from './reach.ts';
import { TextView, useKit, useTextString } from './text.tsx';
import { showTips } from './tooltip.ts';
import { openPresses } from './where.ts';
import type { ButtonProps, Where } from './api.ts';

export type { ButtonProps, Tone } from './api.ts';

type Settled = ReturnType<typeof createSettle>;

/** `state`, inside the kit: whose running and failing the button shows, when that isn't only its own press's. */
export function Button(props: ButtonProps & { state?: Settled | undefined }): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    const isInReach = useReach();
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
    const content = () => (
        <>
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
        </>
    );
    // Set once the button is drawn; only a button with `onOpen` opens on a modified or middle click.
    let presses: { pressed: (opens: true) => void } | null = null;
    const pressed = () => {
        if (presses !== null) presses.pressed(true);
        else press('here');
    };
    showTips();
    return (
        <Standalone state={control} kit="button">
            <span
                data-tone={props.tone ?? 'normal'}
                data-command={props.command}
                data-icon-only={props.iconOnly === true ? '' : undefined}
                data-tip={props.iconOnly === true && label() !== undefined ? '' : undefined}
                data-busy={control.busy() ? '' : undefined}
                ref={(element: HTMLElement) => {
                    // Not listened for at a button that was given no `onOpen`: most are, and a message has several.
                    if (!('onOpen' in props)) return;
                    presses = openPresses(
                        element,
                        () => (props.onOpen === undefined || disabled() ? undefined : true),
                        (_opens, where) => press(where),
                    );
                }}
            >
                <Show
                    when={isInReach()}
                    fallback={
                        <>
                            <button
                                type="button"
                                aria-disabled={disabled() ? 'true' : 'false'}
                                aria-label={label() === undefined ? undefined : string(label()!)}
                                data-part="button"
                                onClick={(event) => {
                                    // A click that opened elsewhere was taken by `openPresses`.
                                    if (!disabled() && !event.defaultPrevented) pressed();
                                }}
                                onKeyDown={(event) => {
                                    // On the key going down, as the widget takes it; the click a browser makes of the key is not made.
                                    if (
                                        (event.key !== 'Enter' && event.key !== ' ') ||
                                        event.defaultPrevented ||
                                        event.repeat
                                    )
                                        return;
                                    event.preventDefault();
                                    if (!disabled()) pressed();
                                }}
                            >
                                <span style="display: contents">{content()}</span>
                            </button>
                            <div role="status" data-part="resting-status" />
                        </>
                    }
                >
                    <InteractButton
                        {...{
                            get label() {
                                return label() === undefined ? null : string(label()!);
                            },
                            get disabled() {
                                return disabled();
                            },
                            onPress: pressed,
                        }}
                    >
                        {content()}
                    </InteractButton>
                </Show>
            </span>
        </Standalone>
    );
}
