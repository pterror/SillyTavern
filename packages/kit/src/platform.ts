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

/** Saves `contents` as a file named `name`, of media type `type`, through the browser's download. */
export function download(name: string, contents: string, type: string): void {
    const url = URL.createObjectURL(new Blob([contents], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
}

/**
 * The browser's file chooser for files of the types `accept` names (an input's `accept`). Resolves to the files
 * chosen, or none when it is cancelled (the input's `cancel` event).
 */
export function chooseFiles(options: { readonly accept: string; readonly multiple?: boolean }): Promise<File[]> {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = options.accept;
        input.multiple = options.multiple === true;
        input.addEventListener(
            'change',
            () => {
                resolve([...(input.files ?? [])]);
            },
            { once: true },
        );
        input.addEventListener(
            'cancel',
            () => {
                resolve([]);
            },
            { once: true },
        );
        input.click();
    });
}
