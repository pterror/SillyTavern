import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { Icon } from './icons.tsx';
import { TextView } from './text.tsx';

export type StatusTone = 'info' | 'ok' | 'warning' | 'error' | 'busy';

/** A state in words: warnings and errors are announced at once, the rest when the reader is idle. */
export function Status(props: {
    tone: StatusTone;
    text: Text;
    action?: { label: Text; onPress: () => PromiseLike<unknown> | void } | undefined;
}): JSX.Element {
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
