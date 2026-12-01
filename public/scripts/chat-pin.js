const THRESHOLD = 1;

/** @type {HTMLElement | null} */
let chat = null;
let pinned = true;
let lastHeight = 0;
/** The chat's end, as a scroll position, when its height was last seen */
let lastEnd = 0;
let follows = () => true;

/**
 * The topmost message in view and where its top edge is below the chat's top edge, taken when the chat last scrolled
 * @type {{ message: Element, top: number } | null}
 */
let anchor = null;

const atEnd = () => !chat || chat.scrollHeight - chat.scrollTop - chat.clientHeight <= THRESHOLD;

const endOf = () => (chat ? chat.scrollHeight - chat.clientHeight : 0);

/** @returns {number} the chat's top edge in the viewport */
const topEdge = () => (chat ? chat.getBoundingClientRect().top + chat.clientTop : 0);

/** Takes the topmost message in view as what keeps its place */
function anchorInView() {
    anchor = null;
    if (!chat) return;
    const edge = topEdge();
    for (const message of chat.children) {
        if (!message.classList.contains('mes')) continue;
        const box = message.getBoundingClientRect();
        if (box.bottom > edge) {
            anchor = { message, top: box.top - edge };
            return;
        }
    }
}

const sizes = new ResizeObserver((entries) => {
    if (!chat) return;
    for (const entry of entries) {
        if (entry.target !== chat && !entry.target.isConnected) sizes.unobserve(entry.target);
    }
    const height = chat.offsetHeight;
    const boxDelta = height - lastHeight;
    lastHeight = height;
    lastEnd = endOf();
    if (pinned && follows()) {
        if (!atEnd()) chat.scrollTop = chat.scrollHeight;
        return;
    }
    if (Math.abs(boxDelta) > THRESHOLD && !atEnd()) {
        chat.scrollTop -= boxDelta;
        anchorInView();
        return;
    }
    if (!anchor?.message.isConnected) {
        anchorInView();
        return;
    }
    const moved = anchor.message.getBoundingClientRect().top - topEdge() - anchor.top;
    if (moved !== 0) chat.scrollTop += moved;
});

/**
 * Keeps the chat where it is read when its box or its content changes height. Pinned is whether the chat was at its
 * end when it last scrolled; while pinned and following its end, any change in height keeps it at its end. Otherwise
 * a change in the box's own height keeps what is at its bottom edge in place, and a change in its content's height
 * keeps the top edge of the topmost message in view where it is on screen. What is in view is taken again each time
 * the chat scrolls.
 * @param {HTMLElement} element the chat
 * @param {() => boolean} followsEnd whether a pinned chat follows its end now (the auto-scroll setting)
 */
export function initChatPin(element, followsEnd) {
    chat = element;
    follows = followsEnd;
    lastHeight = chat.offsetHeight;
    pinned = atEnd();
    lastEnd = endOf();
    anchorInView();
    chat.addEventListener('scroll', () => {
        // The chat's height may have grown since the scroll this event tells of: a scroll to where its end was then
        // leaves it pinned.
        pinned = atEnd() || (pinned && chat.scrollTop >= lastEnd - THRESHOLD);
        lastEnd = endOf();
        anchorInView();
    }, { passive: true });
    sizes.observe(chat);
    for (const child of chat.children) sizes.observe(child);
}

/**
 * Whatever is put into the chat is told here, so a change in its height keeps the chat where it is read.
 * @param {Element} element
 */
export function watchChatContent(element) {
    sizes.observe(element);
}
