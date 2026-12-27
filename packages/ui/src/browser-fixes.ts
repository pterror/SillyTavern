// What single browsers need.

const isTyping = (document: Document): boolean => {
    const active = document.activeElement;
    return (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
    );
};

/**
 * Firefox copies a `<q>` with its quotation marks beside the ones in the text, so a quoted passage of a message is
 * copied with them twice. The selection is copied with each `<q>` as a `<span>`.
 */
function copyQuotesOnce(document: Document): void {
    const unquoted = (node: Node): Node => {
        if (!(node instanceof Element) || node.localName !== 'q') return node.cloneNode(true);
        const span = document.createElement('span');
        for (const child of node.childNodes) span.append(unquoted(child));
        return span;
    };
    document.addEventListener('copy', (event) => {
        if (isTyping(document)) return;
        const selection = document.getSelection();
        if (selection === null || selection.rangeCount === 0) return;
        if (selection.anchorNode?.parentElement?.closest('.mes_text') == null) return;
        const copy = document.createDocumentFragment();
        for (const child of selection.getRangeAt(0).cloneContents().childNodes) copy.append(unquoted(child));
        const range = document.createRange();
        range.selectNodeContents(copy);
        event.preventDefault();
        event.clipboardData?.setData('text/plain', range.toString());
    });
}

export function applyBrowserFixes(document: Document): void {
    const view = document.defaultView!;
    const { userAgent, platform, maxTouchPoints } = view.navigator;
    const isFirefox = /firefox/i.test(userAgent);
    const isApple = /iPad|iPhone|iPod/.test(platform) || (platform === 'MacIntel' && maxTouchPoints > 1);
    const isMobile = isApple || /Android|Mobi/i.test(userAgent);
    if (isFirefox) copyQuotesOnce(document);
    if (isMobile) {
        // After the keyboard or a turn of the device changed the viewport, the page is laid out again.
        const layOut = () => {
            // In Firefox on Android this breaks the keyboard's word suggestions.
            if (isFirefox && isTyping(document)) return;
            document.documentElement.style.position = 'fixed';
            view.requestAnimationFrame(() => void (document.documentElement.style.position = ''));
        };
        view.addEventListener('resize', layOut);
        view.addEventListener('orientationchange', layOut);
    }
    // `--doc-height`: the height the stylesheets lay the page out in, which `vh` isn't where a toolbar covers part of it.
    const measure = () => {
        document.documentElement.style.setProperty('--doc-height', `${view.innerHeight}px`);
    };
    view.addEventListener('resize', measure);
    measure();
    // The stylesheets have rules for Safari and for the app installed.
    if (isApple || /^((?!chrome|chromium|android|crios|fxios|edg).)*safari/i.test(userAgent))
        document.body.classList.add('safari');
    if (view.matchMedia('(display-mode: standalone)').matches) document.body.classList.add('PWA');
}
