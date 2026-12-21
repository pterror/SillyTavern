import { Show, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';

/**
 * Draws `children` once its own place (an element of `data-kit` `kit`, drawing no box) is in the page: interact's
 * modal dialog shows its popup in its first draw, which Solid runs while a dialog drawn inside another is still in the
 * template contents document, where `showPopover` throws. TODO: draw at once when interact shows a popup that first
 * draws outside the page.
 */
export function Placed(props: {
    kit: string;
    onPlace?: ((element: HTMLElement) => void) | undefined;
    children: JSX.Element;
}): JSX.Element {
    const [placed, setPlaced] = createSignal(false);
    let place: HTMLElement | undefined;
    onSettled(() => {
        let frame = 0;
        const check = () => {
            if (place?.isConnected === true) setPlaced(true);
            else frame = requestAnimationFrame(check);
        };
        if (place?.isConnected === true) setPlaced(true);
        else queueMicrotask(check);
        return () => cancelAnimationFrame(frame);
    });
    return (
        <div
            ref={(element: HTMLElement) => {
                place = element;
                props.onPlace?.(element);
            }}
            data-kit={props.kit}
        >
            <Show when={placed()}>{props.children}</Show>
        </div>
    );
}
