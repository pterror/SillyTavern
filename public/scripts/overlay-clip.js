import { setHoles } from './util/underlay-clip.js';

/**
 * Theme setting `clip_behind_overlays` (body.clipBehindOverlays): whatever lies behind an open top-layer element
 * (popover, dialog, fullscreen element) is cut away where it paints, so the window background shows through a
 * translucent overlay instead of the page. Overlays are known from the document's toggle, close and fullscreenchange
 * events, so no overlay registers itself.
 */

const SOURCE = 'overlay-clip';
/** A dialog opened with show() is not in the top layer. */
const OPEN_SELECTOR = ':popover-open, dialog:modal';
/** Page layers that are the background itself, never cut. */
const BACKGROUND_SELECTOR = '#bg1, #bg_custom';
const REPLACED_SELECTOR = 'img, video, canvas, svg, iframe';

/** @typedef {import('./util/underlay-clip.js').Rect} Rect */

/** Open overlays in top-layer order, bottom first. @type {Set<HTMLElement>} */
const open = new Set();
/** Elements holding this module's holes. @type {Set<HTMLElement>} */
const cut = new Set();
let frame = 0;
let lastBoxes = '';

/** @param {HTMLElement} el */
function opened(el) {
    open.delete(el);
    open.add(el);
}

/**
 * beforetoggle orders the overlay as it enters the top layer; toggle catches a dialog shown by a browser that fires
 * no beforetoggle for dialogs.
 * @param {Event} event
 */
function onToggle(event) {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    const state = event instanceof ToggleEvent ? event.newState : 'closed';
    if (state === 'closed') open.delete(el);
    else if (event.type === 'beforetoggle' || !open.has(el)) opened(el);
    scheduleUpdate();
}

/** @type {HTMLElement | null} */
let fullscreen = null;

function onFullscreen() {
    if (fullscreen) open.delete(fullscreen);
    const now = document.fullscreenElement;
    fullscreen = now instanceof HTMLElement ? now : null;
    if (fullscreen) opened(fullscreen);
    scheduleUpdate();
}

/**
 * Drops overlays that closed without an event: a popover removed from the DOM, or one whose beforetoggle was
 * canceled.
 * @returns {HTMLElement[]} open overlays in the top layer, bottom first
 */
function overlays() {
    for (const el of [...open]) if (!el.isConnected || !(el.matches(OPEN_SELECTOR) || el === fullscreen)) open.delete(el);
    return [...open];
}

/**
 * True if `el` paints its own box: background, shadow, backdrop filter, visible border, or replaced content.
 * @param {HTMLElement} el
 * @param {CSSStyleDeclaration} style
 */
function paintsItself(el, style) {
    if (el.matches(REPLACED_SELECTOR)) return true;
    const seen = (/** @type {string} */ color) => !/^(transparent|rgba\(.*,\s*0\))$/.test(color);
    return seen(style.backgroundColor) || style.backgroundImage !== 'none' || style.boxShadow !== 'none'
        || (style.backdropFilter || 'none') !== 'none'
        || ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style[`border${side}Width`]) > 0 && seen(style[`border${side}Color`]));
}

/**
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {CSSStyleDeclaration} style
 * @returns {Rect}
 */
function roundedBox(el, box, style) {
    const length = (/** @type {string} */ value, /** @type {number} */ side) =>
        Math.min(side / 2, value.endsWith('%') ? parseFloat(value) * side / 100 : parseFloat(value) || 0);
    const corner = (/** @type {string} */ value) => {
        const [x, y = x] = value.split(' ');
        return /** @type {[number, number]} */ ([length(x, box.width), length(y, box.height)]);
    };
    const radii = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(corner);
    return { top: box.top, right: box.right, bottom: box.bottom, left: box.left, radii };
}

/**
 * Viewport rects `el` paints: its box if it paints one, plus what its absolute or fixed children paint, which can lie
 * outside it; else what its children paint, since an empty popover may hold positioned children.
 * @param {HTMLElement} el
 * @param {number} depth levels of children to descend
 * @returns {Rect[]}
 */
function painted(el, depth = 4) {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const own = box.width > 0 && box.height > 0 && (depth === 0 || paintsItself(el, style));
    if (depth === 0) return own ? [roundedBox(el, box, style)] : [];
    const children = [...el.children].flatMap((child) => {
        if (!(child instanceof HTMLElement) || !child.checkVisibility()) return [];
        if (own && !['absolute', 'fixed'].includes(getComputedStyle(child).position)) return [];
        return painted(child, depth - 1);
    });
    return own ? [roundedBox(el, box, style), ...children] : children;
}

/**
 * `covers` clipped to `box`, in coordinates relative to `origin`.
 * @param {Rect} box
 * @param {Rect[]} covers
 * @param {Rect} origin
 * @returns {Rect[]}
 */
function holesIn(box, covers, origin) {
    /** @type {Rect[]} */
    const out = [];
    for (const c of covers) {
        const top = Math.max(box.top, c.top) - origin.top;
        const bottom = Math.min(box.bottom, c.bottom) - origin.top;
        const left = Math.max(box.left, c.left) - origin.left;
        const right = Math.min(box.right, c.right) - origin.left;
        if (bottom <= top || right <= left) continue;
        out.push({ top, right, bottom, left, ...(c.radii ? { radii: c.radii } : {}) });
    }
    return out;
}

/**
 * Cuts `covers` out of `el` anywhere in the viewport, since what it paints can lie outside its box.
 * @param {HTMLElement} el
 * @param {Rect[]} covers
 */
function cutOut(el, covers) {
    const box = el.getBoundingClientRect();
    const viewport = { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
    const rects = holesIn(viewport, covers, box);
    if (rects.length === 0) {
        clear(el);
        return;
    }
    setHoles(el, SOURCE, rects, { top: -box.top, left: -box.left, right: innerWidth - box.left, bottom: innerHeight - box.top });
    cut.add(el);
}

/** @param {HTMLElement} el */
function clear(el) {
    setHoles(el, SOURCE, []);
    cut.delete(el);
}

function update() {
    const stack = on() ? overlays().filter(el => el.checkVisibility()) : [];
    if (stack.length === 0) {
        for (const el of [...cut]) clear(el);
        return;
    }
    /** @type {Set<HTMLElement>} */
    const kept = new Set();
    /** @type {Rect[]} */
    let above = [];
    for (let i = stack.length - 1; i >= 0; i--) {
        const el = stack[i];
        if (above.length > 0) {
            cutOut(el, above);
            kept.add(el);
        }
        above = [...above, ...painted(el)];
    }
    // The page under the top layer: every child of body that isn't an overlay or the background. A top-layer
    // descendant isn't clipped by its ancestors' clip-path.
    for (const layer of document.body.children) {
        if (!(layer instanceof HTMLElement) || open.has(layer) || layer.matches(BACKGROUND_SELECTOR)) continue;
        if (!layer.checkVisibility()) continue;
        cutOut(layer, above);
        kept.add(layer);
    }
    for (const el of [...cut]) if (!kept.has(el)) clear(el);
}

/** @returns {string} the boxes of the open overlays and the cut layers */
function boxesKey() {
    return [...overlays(), ...cut].map((el) => {
        const r = el.getBoundingClientRect();
        return `${r.left},${r.top},${r.right},${r.bottom}`;
    }).join(';');
}

function on() {
    return document.body.classList.contains('clipBehindOverlays');
}

/**
 * Updates next frame, then checks each frame while an overlay is open: an anchored overlay moves with its anchor,
 * and a layer moves with the page, with no event for either.
 */
function scheduleUpdate() {
    lastBoxes = '';
    if (frame) return;
    frame = requestAnimationFrame(function step() {
        const boxes = boxesKey();
        if (boxes !== lastBoxes) update();
        lastBoxes = boxesKey();
        frame = on() && overlays().length > 0 ? requestAnimationFrame(step) : 0;
    });
}

/** Call when body.clipBehindOverlays changes. */
export function overlayClipChanged() {
    scheduleUpdate();
}

export function initOverlayClip() {
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(OPEN_SELECTOR))) opened(el);
    document.addEventListener('beforetoggle', onToggle, true);
    document.addEventListener('toggle', onToggle, true);
    document.addEventListener('close', onToggle, true);
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener('resize', scheduleUpdate);
    scheduleUpdate();
}
