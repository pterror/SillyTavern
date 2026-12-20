import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Button } from './button.tsx';
import { Icon } from './icons.tsx';
import { TextView } from './text.tsx';
import type { StatusProps } from './api.ts';

export type { StatusTone } from './api.ts';

/** A state in words: warnings and errors are announced at once, the rest when the reader is idle. */
export function Status(props: StatusProps): JSX.Element {
    const urgent = () => props.tone === 'error' || props.tone === 'warning';
    return (
        <div data-kit="status" data-tone={props.tone} role={urgent() ? 'alert' : 'status'}>
            <Icon name={props.tone} />
            <span data-part="text">
                <TextView text={props.text} />
            </span>
            <Show when={props.action}>{(action) => <Button label={action().label} onPress={action().onPress} />}</Show>
        </div>
    );
}
