import { untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { createDialog } from '@pterror/interact-solid/2/dialog';
import type { Headless } from '@pterror/interact-solid/ready';
import { TextView } from './text.tsx';
import { drawChild } from './view.ts';
import type { DialogProps } from './api.ts';

type Part = Parameters<Headless['propsOf']>[0];

/**
 * A modal dialog (interact's), open while it is drawn: everything else is inert and focus goes into it. Escape or a
 * press outside calls `onClose`, as the app's own cancel action would; the app stops drawing it to close it.
 *
 * A dialog over another (a confirmation) is drawn in the other's children: then the lower one is inert, a press in
 * the upper one is inside the lower one, and Escape closes only the upper one.
 */
export function Dialog(props: DialogProps): JSX.Element {
    // `onOpenChange` is read by name, so the generated props type doesn't list it.
    const options = {
        open: true,
        titled: true,
        onOpenChange: (open: boolean) => {
            if (!open) props.onClose();
        },
    };
    const dialog = createDialog(options);
    // propsOf follows a part by its identity, so the first view's parts serve for every later view.
    const root = untrack(() => dialog.view().root);
    const [title] = (root.content as readonly ({ part: Part } | object)[]).flatMap((child) =>
        'part' in child ? [child.part] : [],
    );
    return (
        <>
            <div {...dialog.propsOf(root)} data-kit="dialog">
                <h2 {...dialog.propsOf(title!)}>
                    <TextView text={props.title} />
                </h2>
                <div data-part="body">{drawChild(props.children)}</div>
                <div data-part="actions">{drawChild(props.actions)}</div>
            </div>
            <span {...dialog.liveRegion} />
        </>
    );
}
