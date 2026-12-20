import type { JSX } from '@solidjs/web';
import { Dialog as InteractDialog } from '@pterror/interact-solid/2/dialog';
import { TextView } from './text.tsx';
import { drawChild } from './view.ts';
import type { DialogProps } from './api.ts';

/**
 * A modal dialog (interact's), open while it is drawn: everything else is inert and focus goes into it. Escape or a
 * press outside calls `onClose`, as the app's own cancel action would; the app stops drawing it to close it.
 */
export function Dialog(props: DialogProps): JSX.Element {
    // interact's dialog focuses into itself as it opens, before the widget it focuses listens, and that widget then
    // drops keys until focus moves. Moving focus out and back once it has opened lets the widget hear it.
    const rehear = (body: HTMLElement) =>
        requestAnimationFrame(() => {
            const at = document.activeElement;
            if (!(at instanceof HTMLElement) || body.closest('[role=dialog]')?.contains(at) !== true) return;
            at.blur();
            at.focus();
        });
    return (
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
            <div data-kit="dialog" ref={rehear}>
                <div data-part="body">{drawChild(props.children)}</div>
                <div data-part="actions">{drawChild(props.actions)}</div>
            </div>
        </InteractDialog>
    );
}
