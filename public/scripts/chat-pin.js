/** CSS px. Needed because scrollTop is fractional while scrollHeight and clientHeight are rounded. */
const THRESHOLD = 1;

/** @type {HTMLElement | null} */
let chat = null;
let pinned = true;
let lastHeight = 0;
/** Max scrollTop in the last drawn layout */
let drawnEnd = 0;
/** scrollTop as of the last `scrolled()`; a different value means a scroll not yet handled */
let seenTop = 0;
/** True if the chat had no layout box (e.g. display: none) at the last resize */
let boxless = false;

/**
 * Topmost visible message and its top offset from the chat's top edge, in px. Updated on scroll.
 * @type {{ message: Element, top: number } | null}
 */
let anchor = null;

const atEnd = () => !chat || chat.scrollHeight - chat.scrollTop - chat.clientHeight <= THRESHOLD;

const endOf = () => (chat ? chat.scrollHeight - chat.clientHeight : 0);

const hasBox = () => !!chat && chat.getClientRects().length > 0;

/** @returns {number} viewport y of the chat's content top edge */
const topEdge = () => (chat ? chat.getBoundingClientRect().top + chat.clientTop : 0);

/**
 * Scrolls relatively so an in-progress user scroll on another thread (Firefox's async scrolling) is added to rather
 * than undone.
 * @param {number} delta
 */
const scrollBy = delta => chat?.scrollBy({ top: delta, behavior: 'instant' });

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

/** Handles a scroll. Compares against `drawnEnd` because the scroll was made against the last drawn layout. */
function scrolled() {
    if (!chat) return;
    pinned = atEnd() || chat.scrollTop >= drawnEnd - THRESHOLD;
    anchorInView();
    seenTop = chat.scrollTop;
}

/**
 * Restores the reading position after a height change.
 * @param {boolean} placeLost the scroll position was reset, as when the chat regains its layout box
 */
function keepPlace(placeLost) {
    if (!chat) return;
    const height = chat.offsetHeight;
    const boxDelta = height - lastHeight;
    lastHeight = height;
    if (pinned) {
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

// ResizeObserver callbacks run after layout and before paint, batching all size changes of a frame.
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
    // A scroll made in a requestAnimationFrame callback fires its event only next frame, so check scrollTop here.
    if (!placeLost && chat.scrollTop !== seenTop) scrolled();
    keepPlace(placeLost);
    pinned = pinned || atEnd();
    drawnEnd = endOf();
    seenTop = chat.scrollTop;
});

/**
 * Keeps the reading position in `element` stable across height changes.
 * - Pinned (at the bottom, including content too short to scroll): stays at the bottom. Only a user scroll away from
 *   the bottom unpins.
 * - Unpinned, container height changed: keeps the content at the bottom edge in place.
 * - Unpinned, content height changed: keeps the topmost visible message at the same screen position. The anchor
 *   message is re-picked on every scroll.
 * @param {HTMLElement} element the chat container
 */
export function initChatPin(element) {
    chat = element;
    lastHeight = chat.offsetHeight;
    pinned = atEnd();
    drawnEnd = endOf();
    seenTop = chat.scrollTop;
    boxless = !hasBox();
    anchorInView();
    chat.addEventListener('scroll', () => {
        // Regaining a layout box resets scrollTop; that is not a user scroll. The resize observer restores the place.
        if (!boxless && hasBox() && element.scrollTop !== seenTop) scrolled();
    }, { passive: true });
    sizes.observe(chat);
    for (const child of chat.children) sizes.observe(child);
}

/**
 * Call for each element added to the chat, so its height changes are tracked.
 * @param {Element} element
 */
export function watchChatContent(element) {
    sizes.observe(element);
}
