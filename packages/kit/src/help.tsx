import type { JSX } from '@solidjs/web';
import { Disclosure } from '@pterror/interact-solid/2/disclosure';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Icon } from './icons.tsx';
import { TextView, useTextString } from './text.tsx';

/**
 * An info button that shows a Text: the one way to attach help, reachable by keyboard and touch. The panel's id is
 * `id` where given, for a control's description. Until interact has a non-modal popup, the panel opens in place.
 */
export function Help(props: { id?: string | undefined; about: Text; text: Text }): JSX.Element {
    const string = useTextString();
    return (
        <span data-kit="help">
            <Disclosure
                {...{
                    get label() {
                        return string(text`Help: ${props.about}`);
                    },
                    get partIds() {
                        return props.id === undefined ? undefined : { panel: props.id };
                    },
                    get summary() {
                        return <Icon name="help" />;
                    },
                }}
            >
                <TextView text={props.text} />
            </Disclosure>
        </span>
    );
}
