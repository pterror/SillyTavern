import { onCleanup } from 'solid-js';

/**
 * Runs `callback` whenever the page is shown again: the document becomes visible or the window takes focus. Stops
 * with the calling owner.
 */
export function whenShown(callback: () => void): void {
    const onVisibility = () => {
        if (document.visibilityState === 'visible') callback();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', callback);
    onCleanup(() => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('focus', callback);
    });
}
