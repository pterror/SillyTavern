import { Show, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Button } from './button.tsx';
import { Icon } from './icons.tsx';
import { whenLeftAlone } from './left-alone.ts';
import { TextView } from './text.tsx';
import type { StatusProps } from './api.ts';

export type { StatusTone } from './api.ts';

const EXPIRES_MS = 30_000;

/** A state in words: warnings and errors are announced at once, the rest when the reader is idle. */
export function Status(props: StatusProps): JSX.Element {
    const urgent = () => props.tone === 'error' || props.tone === 'warning';
    let drawn: HTMLElement | undefined;
    onSettled(() => {
        if (props.onExpire === undefined) return;
        return whenLeftAlone(drawn!, EXPIRES_MS, () => props.onExpire?.());
    });
    return (
        <div
            ref={(element: HTMLElement) => (drawn = element)}
            data-kit="status"
            data-tone={props.tone}
            role={urgent() ? 'alert' : 'status'}
        >
            <Icon name={props.tone} />
            <span data-part="text">
                <TextView text={props.text} />
            </span>
            <Show when={props.action}>{(action) => <Button label={action().label} onPress={action().onPress} />}</Show>
        </div>
    );
}
