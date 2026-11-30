const THRESHOLD = 1;

/** @type {HTMLElement | null} */
let chat = null;
let pinned = true;
let lastHeight = 0;
let follows = () => true;

const atEnd = () => !chat || chat.scrollHeight - chat.scrollTop - chat.clientHeight <= THRESHOLD;

const sizes = new ResizeObserver((entries) => {
    if (!chat) return;
    for (const entry of entries) {
        if (entry.target !== chat && !entry.target.isConnected) sizes.unobserve(entry.target);
    }
    const height = chat.offsetHeight;
    const boxDelta = height - lastHeight;
    lastHeight = height;
    if (pinned && follows()) {
        if (!atEnd()) chat.scrollTop = chat.scrollHeight;
        return;
    }
    if (Math.abs(boxDelta) > THRESHOLD && !atEnd()) chat.scrollTop -= boxDelta;
});

/**
 * Keeps the chat where it is read when its box or its content changes height. Pinned is whether the chat was at its
 * end when it last scrolled; while pinned and following its end, any change in height keeps it at its end. Unpinned, a
 * change in the box's own height keeps what is at its bottom edge in place.
 * @param {HTMLElement} element the chat
 * @param {() => boolean} followsEnd whether a pinned chat follows its end now (the auto-scroll setting)
 */
export function initChatPin(element, followsEnd) {
    chat = element;
    follows = followsEnd;
    lastHeight = chat.offsetHeight;
    pinned = atEnd();
    chat.addEventListener('scroll', () => { pinned = atEnd(); }, { passive: true });
    sizes.observe(chat);
    for (const child of chat.children) sizes.observe(child);
}

/**
 * Whatever is put into the chat is told here, so a change in its height keeps a pinned chat at its end.
 * @param {Element} element
 */
export function watchChatContent(element) {
    sizes.observe(element);
}

/** @returns {boolean} whether the chat is pinned to its end, where it follows its content's height */
export function chatPinned() {
    return pinned && follows();
}
