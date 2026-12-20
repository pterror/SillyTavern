import type { JSX } from '@solidjs/web';
import { Popup } from '@pterror/interact-solid/2/popup';
import { text } from '@st/protocol/text';
import { Icon } from './icons.tsx';
import { TextView, useTextString } from './text.tsx';
import type { HelpProps } from './api.ts';

/**
 * An info button that shows a Text in a non-modal popup against it: the one way to attach help, reachable by keyboard
 * and touch. The popup's id is `id` where given, for a control's description; it is in the document while closed, so
 * the description holds then too.
 */
export function Help(props: HelpProps & { id?: string | undefined }): JSX.Element {
    const string = useTextString();
    const name = () => text`Help: ${props.about}`;
    return (
        <span data-kit="help">
            <Popup
                {...{
                    get label() {
                        return string(name());
                    },
                    get partIds() {
                        return props.id === undefined ? undefined : { content: props.id };
                    },
                    // The popup's button is named by what it holds: the icon is hidden, so its name is text beside it.
                    get trigger() {
                        return (
                            <>
                                <Icon name="help" />
                                <span data-part="name">
                                    <TextView text={name()} />
                                </span>
                            </>
                        );
                    },
                }}
            >
                <TextView text={props.text} />
            </Popup>
        </span>
    );
}
