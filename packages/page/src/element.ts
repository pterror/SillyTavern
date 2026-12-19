import { onSettled } from 'solid-js';

/** Ref callback that runs `setup` after mount; its returned cleanup runs with the calling component's. */
export function elementSetup<T extends Element>(setup: (element: T) => void | (() => void)): (element: T) => void {
    let element: T | undefined;
    onSettled(() => (element === undefined ? undefined : setup(element)));
    return (el) => {
        element = el;
    };
}

/** A keyed DOM move can blur a surviving control; refocus it unless focus has moved to another control. */
export function preserveFocus(change: () => void): void {
    const focused = document.activeElement;
    change();
    if (focused instanceof HTMLElement && focused.isConnected && document.activeElement === document.body)
        focused.focus({ preventScroll: true });
}
