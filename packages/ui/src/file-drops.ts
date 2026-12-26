const HOVER_CLASSES = ['drop_target', 'dragover', 'no_animation'];

/** What is dropped on the window from outside it. `urls`: dropped without a file, and not readable from here. */
export function listenForDrops(to: {
    files: (files: readonly File[]) => void;
    urls: (urls: readonly string[]) => void;
}): void {
    const { body } = document;
    let isOwn = false;
    const light = (on: boolean) => {
        for (const name of HOVER_CLASSES) body.classList.toggle(name, on);
    };
    const isWanted = (event: DragEvent) =>
        !isOwn &&
        !event.defaultPrevented &&
        event.dataTransfer?.types.some((type) => type === 'Files' || type === 'text/uri-list') === true;

    document.addEventListener('dragstart', () => void (isOwn = true), true);
    document.addEventListener('dragend', () => void (isOwn = false), true);
    body.addEventListener('dragover', (event) => {
        if (!isWanted(event)) return;
        event.preventDefault();
        light(true);
    });
    body.addEventListener('dragleave', (event) => {
        // Without another element entered, the pointer left the window.
        if (event.relatedTarget === null) light(false);
    });
    body.addEventListener('drop', (event) => {
        light(false);
        if (!isWanted(event)) return;
        event.preventDefault();
        const files = [...event.dataTransfer!.files];
        if (files.length > 0) {
            to.files(files);
            return;
        }
        const urls = event
            .dataTransfer!.getData('text/uri-list')
            .split(/\r?\n/)
            .filter((line) => line !== '' && !line.startsWith('#'));
        void Promise.all(urls.map(fileAt)).then((read) => {
            const found = read.filter((file) => file !== null);
            const others = urls.filter((_, index) => read[index] === null);
            if (found.length > 0) to.files(found);
            if (others.length > 0) to.urls(others);
        });
    });
}

/** Null: the browser may not read it. */
async function fileAt(url: string): Promise<File | null> {
    try {
        // oxlint-disable-next-line no-restricted-globals -- another site's file, which the person dropped here
        const response = await fetch(url);
        if (!response.ok) return null;
        const data = await response.blob();
        const extension = data.type.split('/')[1] ?? '';
        const name = decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? '');
        return new File([data], name.includes('.') ? name : `file.${extension}`, { type: data.type });
    } catch {
        return null;
    }
}
