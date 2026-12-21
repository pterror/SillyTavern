import type { JSX } from '@solidjs/web';
import { Dialog as InteractDialog } from '@pterror/interact-solid/2/dialog';
import { Placed } from './placed.tsx';
import { TextView } from './text.tsx';
import { drawChild } from './view.ts';
import type { DialogProps } from './api.ts';

/**
 * A modal dialog (interact's), open while it is drawn: everything else is inert and focus goes into it. Escape or a
 * press outside calls `onClose`, as the app's own cancel action would; the app stops drawing it to close it.
 *
 * A dialog over another (a confirmation) is drawn in the other's children: then the lower one is inert, a press in
 * the upper one is inside the lower one, and Escape closes only the upper one.
 */
export function Dialog(props: DialogProps): JSX.Element {
    // interact's dialog closes on an Escape another dialog inside it already took.
    const keepEscape = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && event.defaultPrevented) event.stopPropagation();
    };
    return (
        <Placed kit="dialog-place" onPlace={(element) => element.addEventListener('keydown', keepEscape)}>
            <InteractDialog
                {...{
                    open: true,
                    titled: true,
                    get title() {
                        return (
                            <h2 data-part="title">
                                <TextView text={props.title} />
                            </h2>
                        );
                    },
                    onOpenChange: (open: boolean) => {
                        if (!open) props.onClose();
                    },
                }}
            >
                <div data-kit="dialog">
                    <div data-part="body">{drawChild(props.children)}</div>
                    <div data-part="actions">{drawChild(props.actions)}</div>
                </div>
            </InteractDialog>
        </Placed>
    );
}
