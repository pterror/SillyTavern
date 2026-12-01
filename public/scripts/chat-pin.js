/** CSS pixels: scrollTop is fractional while scrollHeight and clientHeight are rounded */
const THRESHOLD = 1;

/** @type {HTMLElement | null} */
let chat = null;
let pinned = true;
let lastHeight = 0;
/** The chat's end, as a scroll position, in the layout last drawn */
let drawnEnd = 0;
/** The chat's scroll position when it was last taken into account; a scroll to anywhere else is still to be */
let seenTop = 0;
/** Whether the chat had no box when its size was last seen */
let boxless = false;
let follows = () => true;

/**
 * The topmost message in view and where its top edge is below the chat's top edge, taken when the chat last scrolled
 * @type {{ message: Element, top: number } | null}
 */
let anchor = null;

const atEnd = () => !chat || chat.scrollHeight - chat.scrollTop - chat.clientHeight <= THRESHOLD;

const endOf = () => (chat ? chat.scrollHeight - chat.clientHeight : 0);

const hasBox = () => !!chat && chat.getClientRects().length > 0;

/** @returns {number} the chat's top edge in the viewport */
const topEdge = () => (chat ? chat.getBoundingClientRect().top + chat.clientTop : 0);

/**
 * Relative, so that a scroll the person is making in another thread (Firefox's) is added to rather than undone.
 * @param {number} delta
 */
const scrollBy = delta => chat?.scrollBy({ top: delta, behavior: 'instant' });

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

/** Takes in a scroll of the chat, which was made against the layout last drawn */
function scrolled() {
    if (!chat) return;
    pinned = atEnd() || chat.scrollTop >= drawnEnd - THRESHOLD;
    anchorInView();
    seenTop = chat.scrollTop;
}

/**
 * Moves the chat so it is read where it was before its height changed
 * @param {boolean} placeLost whether the chat's scroll position was lost, as when it gets its box back
 */
function keepPlace(placeLost) {
    if (!chat) return;
    const height = chat.offsetHeight;
    const boxDelta = height - lastHeight;
    lastHeight = height;
    if (pinned && follows()) {
        if (!atEnd()) scrollBy(endOf() - chat.scrollTop + THRESHOLD);
        return;
    }
    if (!placeLost && Math.abs(boxDelta) > THRESHOLD && !atEnd()) {
        scrollBy(-boxDelta);
        anchorInView();
        return;
    }
    if (!anchor?.message.isConnected) {
        anchorInView();
        return;
    }
    const moved = anchor.message.getBoundingClientRect().top - topEdge() - anchor.top;
    if (moved !== 0) scrollBy(moved);
}

// Runs after layout and before the frame is drawn, once for any change in the height of the chat or of what is in it.
const sizes = new ResizeObserver((entries) => {
    if (!chat) return;
    for (const entry of entries) {
        if (entry.target !== chat && !entry.target.isConnected) sizes.unobserve(entry.target);
    }
    if (!hasBox()) {
        boxless = true;
        return;
    }
    const placeLost = boxless;
    boxless = false;
    // A scroll made since the frame began, in an animation frame callback, has its event only in the next frame.
    if (!placeLost && chat.scrollTop !== seenTop) scrolled();
    keepPlace(placeLost);
    pinned = (pinned && follows()) || atEnd();
    drawnEnd = endOf();
    seenTop = chat.scrollTop;
});

/**
 * Keeps the chat where it is read when its box or its content changes height. The chat is pinned while it is at its
 * end, whatever brought it there, including content too short to scroll; only a scroll that leaves the end unpins it.
 * While pinned and following its end, any change in height keeps it at its end. Otherwise a change in the box's own
 * height keeps what is at its bottom edge in place, and a change in its content's height keeps the top edge of the
 * topmost message in view where it is on screen. What is in view is taken again each time the chat scrolls.
 * @param {HTMLElement} element the chat
 * @param {() => boolean} followsEnd whether a pinned chat follows its end now (the auto-scroll setting)
 */
export function initChatPin(element, followsEnd) {
    chat = element;
    follows = followsEnd;
    lastHeight = chat.offsetHeight;
    pinned = atEnd();
    drawnEnd = endOf();
    seenTop = chat.scrollTop;
    boxless = !hasBox();
    anchorInView();
    chat.addEventListener('scroll', () => {
        // A chat that gets its box back has lost its scroll position, which is not a scroll: its place is kept once its
        // size is seen.
        if (!boxless && hasBox() && element.scrollTop !== seenTop) scrolled();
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
