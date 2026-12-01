import { beforeEach, describe, expect, test } from '@jest/globals';

/**
 * A browser's frame, as far as the chat's place depends on it: scroll events for the scrolls made since the last
 * frame's events, then animation frame callbacks, then layout and size observers, run again while they change sizes.
 */

/** @type {Set<FakeResizeObserver>} */
const resizeObservers = new Set();

class FakeResizeObserver {
    /** @param {(entries: { target: any }[]) => void} callback */
    constructor(callback) {
        this.callback = callback;
        /** @type {Map<any, number | null>} each target and its height when last told */
        this.targets = new Map();
        resizeObservers.add(this);
    }
    /** @param {any} target */
    observe(target) { if (!this.targets.has(target)) this.targets.set(target, null); }
    /** @param {any} target */
    unobserve(target) { this.targets.delete(target); }
}

class FakeElement {
    /**
     * @param {number} height
     * @param {boolean} [message]
     */
    constructor(height, message = true) {
        this.height = height;
        this.message = message;
        /** @type {FakeChat | null} */
        this.parent = null;
        this.classList = { contains: (/** @type {string} */ name) => name === 'mes' && this.message };
    }
    get isConnected() { return this.parent !== null; }
    get offsetHeight() { return this.isConnected && !this.parent?.hidden ? this.height : 0; }
    getBoundingClientRect() {
        const chat = /** @type {FakeChat} */ (this.parent);
        let top = -chat.scrollTop;
        for (const child of chat.children) {
            if (child === this) break;
            top += child.offsetHeight;
        }
        return { top, bottom: top + this.offsetHeight };
    }
    remove() {
        if (!this.parent) return;
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent.clamp();
        this.parent = null;
    }
}

globalThis.ResizeObserver = /** @type {any} */ (FakeResizeObserver);

class FakeChat {
    constructor(height = 400) {
        this.boxHeight = height;
        this.hidden = false;
        /** @type {FakeElement[]} */
        this.children = [];
        this.top = 0;
        this.scrollPending = false;
        /** @type {(() => void)[]} */
        this.listeners = [];
        this.clientTop = 0;
    }
    get clientHeight() { return this.hidden ? 0 : this.boxHeight; }
    get offsetHeight() { return this.clientHeight; }
    get scrollHeight() {
        return this.hidden ? 0 : Math.max(this.clientHeight, this.children.reduce((sum, child) => sum + child.height, 0));
    }
    get scrollTop() { return this.hidden ? 0 : this.top; }
    set scrollTop(value) {
        const top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
        if (top === this.top) return;
        this.top = top;
        this.scrollPending = true;
    }
    /** Clamps the scroll position to the content, as layout does */
    clamp() { if (!this.hidden) this.scrollTop = this.top; }
    /** @param {{ top: number }} options */
    scrollBy({ top }) { this.scrollTop = this.top + top; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    getBoundingClientRect() { return { top: 0 }; }
    /**
     * @param {string} type
     * @param {() => void} listener
     */
    addEventListener(type, listener) { if (type === 'scroll') this.listeners.push(listener); }
    /** @param {FakeElement[]} elements */
    append(...elements) {
        for (const element of elements) {
            element.parent = this;
            this.children.push(element);
            watchChatContent(/** @type {any} */ (element));
        }
    }
    replaceChildren() {
        for (const child of [...this.children]) child.remove();
    }
    get distanceFromEnd() { return this.scrollHeight - this.scrollTop - this.clientHeight; }
}

/**
 * Runs one frame
 * @param {FakeChat} chat
 * @param {() => void} [animationFrame] what runs in an animation frame callback
 */
function frame(chat, animationFrame) {
    chat.clamp();
    if (chat.scrollPending) {
        chat.scrollPending = false;
        for (const listener of chat.listeners) listener();
    }
    animationFrame?.();
    for (let pass = 0; pass < 10; pass++) {
        chat.clamp();
        let told = false;
        for (const observer of resizeObservers) {
            const entries = [];
            for (const [target, height] of observer.targets) {
                if (target.offsetHeight !== height) {
                    observer.targets.set(target, target.offsetHeight);
                    entries.push({ target });
                }
            }
            if (entries.length) {
                told = true;
                observer.callback(entries);
            }
        }
        if (!told) return;
    }
}

/** @param {number} height */
const message = height => new FakeElement(height);

const { initChatPin, watchChatContent } = await import('../public/scripts/chat-pin.js');

/** @type {FakeChat} */
let chat;
let autoScroll = true;

/**
 * @param {number[]} heights the messages in the chat
 * @param {number} [top] where it is scrolled to, the end if not given
 */
function open(heights, top) {
    for (const observer of resizeObservers) observer.targets.clear();
    chat = new FakeChat();
    chat.append(...heights.map(message));
    chat.scrollTop = top ?? chat.scrollHeight;
    chat.scrollPending = false;
    initChatPin(/** @type {any} */ (chat), () => autoScroll);
    frame(chat);
}

/** @returns {number} where the top edge of the topmost message in view is below the chat's top edge */
function topMessageEdge() {
    const shown = chat.children.find(child => child.message && child.getBoundingClientRect().bottom > 0);
    return /** @type {FakeElement} */ (shown).getBoundingClientRect().top;
}

describe('a chat with auto-scroll on', () => {
    beforeEach(() => { autoScroll = true; });

    test('stays at its end as its content grows', () => {
        open([100, 100, 100, 100, 100]);
        const last = message(10);
        chat.append(last);
        for (let height = 10; height < 400; height += 7) {
            last.height = height;
            frame(chat);
            expect(chat.distanceFromEnd).toBe(0);
        }
    });

    test('is pinned when its content is too short to scroll, though it was last scrolled away from its end', () => {
        open([100, 100, 100, 100, 100, 100], 0);
        chat.replaceChildren();
        chat.append(message(50));
        frame(chat);
        for (let i = 0; i < 8; i++) {
            chat.append(message(100));
            frame(chat);
        }
        expect(chat.distanceFromEnd).toBe(0);
    });

    test('is pinned when its box grows past its content, though it was last scrolled away from its end', () => {
        open([100, 100, 100, 100, 100], 0);
        chat.boxHeight = 600;
        frame(chat);
        chat.append(message(300));
        frame(chat);
        expect(chat.distanceFromEnd).toBe(0);
    });

    test('is pinned by a scroll to the end drawn, though its content grew before the scroll was told', () => {
        open([100, 100, 100, 100, 100, 100], 100);
        const last = message(10);
        chat.append(last);
        frame(chat);
        chat.scrollTop = chat.scrollHeight;
        last.height = 60;
        frame(chat);
        last.height = 200;
        frame(chat);
        expect(chat.distanceFromEnd).toBe(0);
    });

    test('keeps a scroll made in an animation frame in which its content changed', () => {
        open([100, 100, 100, 100, 100, 100], 100);
        chat.append(message(100));
        frame(chat, () => { chat.scrollTop = chat.scrollHeight; });
        chat.append(message(100));
        frame(chat);
        expect(chat.distanceFromEnd).toBe(0);
    });

    test('stays pinned when its content grows between its own scroll and the event telling of it', () => {
        open([100, 100, 100, 100, 100]);
        const last = message(10);
        chat.append(last);
        for (let height = 10; height < 400; height += 7) {
            last.height = height;
            frame(chat);
            last.height = height + 3;
        }
        frame(chat);
        expect(chat.distanceFromEnd).toBe(0);
    });

    test('is unpinned by a scroll away from its end, and then keeps the top edge of its topmost message in view', () => {
        open([100, 100, 100, 100, 100, 100]);
        chat.scrollTop -= 150;
        frame(chat);
        const edge = topMessageEdge();
        const last = message(50);
        chat.append(last);
        frame(chat);
        last.height = 300;
        frame(chat);
        expect(chat.distanceFromEnd).toBeGreaterThan(150);
        expect(topMessageEdge()).toBe(edge);
    });

    test('stays at its end when it loses its box and gets it back', () => {
        open([100, 100, 100, 100, 100, 100]);
        chat.hidden = true;
        frame(chat);
        chat.append(message(100));
        frame(chat);
        chat.hidden = false;
        chat.top = 0;
        chat.scrollPending = true;
        frame(chat);
        frame(chat);
        expect(chat.distanceFromEnd).toBe(0);
    });

    test('keeps its place when it loses its box and gets it back with its scroll position lost', () => {
        open([100, 100, 100, 100, 100, 100], 150);
        const edge = topMessageEdge();
        chat.hidden = true;
        frame(chat);
        chat.hidden = false;
        chat.top = 0;
        chat.scrollPending = true;
        frame(chat);
        frame(chat);
        expect(chat.scrollTop).toBe(150);
        expect(topMessageEdge()).toBe(edge);
    });
});

describe('a chat with auto-scroll off', () => {
    beforeEach(() => { autoScroll = false; });

    test('keeps the top edge of its topmost message in view at its end', () => {
        open([100, 100, 100, 100, 100, 100]);
        const edge = topMessageEdge();
        chat.append(message(100));
        frame(chat);
        expect(chat.distanceFromEnd).toBe(100);
        expect(topMessageEdge()).toBe(edge);
    });
});
