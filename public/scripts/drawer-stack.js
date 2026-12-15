import { setHoles, uncoveredPieces, unionArea } from './util/underlay-clip.js';
import { setViewState, viewState } from './view-state.js';
import { DRAWER_ORDER } from './settings.js';

const STACK_DRAWER_SELECTOR = '#top-settings-holder > .drawer > .drawer-content';
const DRAWER_SELECTOR = '.drawer-content';
const FLOATING_SELECTOR = '#movingDivs > *, body > .draggable';
const CHAT_TAB_ID = 'chat_tab';
const MAIN_AREA_ID = 'sheld';
const OPEN_SELECTOR = ':popover-open, dialog[open]';
const ORDERED_SELECTOR = `${DRAWER_SELECTOR}, ${FLOATING_SELECTOR}`;
const EDITING_SELECTOR = '.field_editing:not(.field_edit_saving), .mes_editor, .reasoning_editor';
const HOLE_SOURCE = 'drawer-stack';
const REPLACED_SELECTOR = 'img, video, canvas, svg, iframe';
const MAX_ORDER = 1000;
/** The view setting keeping the drawers' order: their elements' ids, the lowest first. */
const SAVED_ORDER_KEY = DRAWER_ORDER.name;
let savedOrderRestored = false;

/** @typedef {import('./util/underlay-clip.js').Rect} Rect */

/** @type {Set<HTMLElement>} */
const cut = new Set();
/** @type {WeakSet<HTMLElement>} */
const wasVisible = new WeakSet();
/** @type {WeakMap<HTMLElement, number>} */
const hiddenOrder = new WeakMap();
/** @type {() => void} */
let onVisibilityChanged = () => {};
/** @type {(el: HTMLElement) => void} */
let onFront = raiseDrawer;
let frame = 0;
/** @type {{ ordered: HTMLElement[] } | null} */
let found = null;

/**
 * Popovers and dialogs the browser said it opened, in the order it opened them (the top layer's order), each with the
 * element it was opened from, if the browser said
 * @type {Map<HTMLElement, Element | null>}
 */
const surfaces = new Map();

function findLayers() {
    if (!found) {
        found = {
            ordered: /** @type {HTMLElement[]} */ ([...document.querySelectorAll(ORDERED_SELECTOR)]),
        };
    }
    return found;
}

/**
 * @param {Element} el
 * @returns {boolean}
 */
function isOpen(el) {
    return el.isConnected && el.matches(OPEN_SELECTOR);
}

/** @param {HTMLElement} el */
function removeSurface(el) {
    surfaces.delete(el);
    sizeWatcher?.unobserve(el);
}

/** @returns {HTMLElement[]} the surfaces open, bottom up */
function openSurfaces() {
    for (const el of [...surfaces.keys()]) {
        // Taken out of the page, a popover closes without saying so
        if (!el.isConnected) removeSurface(el);
    }
    return [...surfaces.keys()].filter(isOpen);
}

/**
 * The panel a surface belongs to: the one holding what it was opened from (or, if the browser didn't say, where it is
 * in the page), through any surface holding that
 * @param {HTMLElement} surface
 * @param {HTMLElement[]} open
 * @returns {HTMLElement | null} none for a surface outside every shown panel
 */
function panelOf(surface, open) {
    const seen = new Set([surface]);
    let at = surfaces.get(surface) ?? surface.parentElement;
    for (let holder = open.find(other => !seen.has(other) && other.contains(at)); holder; holder = open.find(other => !seen.has(other) && other.contains(at))) {
        seen.add(holder);
        at = surfaces.get(holder) ?? holder.parentElement;
    }
    const panel = /** @type {HTMLElement | null} */ (at?.closest(ORDERED_SELECTOR) ?? null);
    return panel && isVisible(panel) ? panel : null;
}

/**
 * @param {Element} el
 * @returns {number}
 */
export function drawerOrder(el) {
    return Number((/** @type {HTMLElement} */ (el)).style.getPropertyValue('--drawerOrder')) || 0;
}

function stackOn() {
    return document.body.classList.contains('stackedDrawers');
}

/** Whether what lies behind a layer or surface is cut away (the theme setting `clip_behind_overlays`), in either drawer mode */
function clipOn() {
    return document.body.classList.contains('clipBehindOverlays');
}

/** @returns {HTMLElement | null} the main area, which lies behind every layer and surface */
function mainArea() {
    return document.getElementById(MAIN_AREA_ID);
}

/** @returns {HTMLElement[]} */
function orderedLayers() {
    return findLayers().ordered;
}

/**
 * @param {HTMLElement} el
 * @returns {boolean}
 */
function isEditing(el) {
    return el.querySelector(EDITING_SELECTOR) !== null;
}

/** @type {WeakSet<HTMLElement>} */
const wasEditing = new WeakSet();

/**
 * @param {HTMLElement} a
 * @param {HTMLElement} b
 */
function compareOrder(a, b) {
    return Number(isEditing(a)) - Number(isEditing(b))
        || drawerOrder(a) - drawerOrder(b)
        || (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
}

/**
 * @param {HTMLElement} el
 */
export function raiseDrawer(el) {
    const others = orderedLayers().filter(other => other !== el);
    let next = Math.max(0, ...others.map(drawerOrder)) + 1;
    if (next > MAX_ORDER) {
        others.filter(other => drawerOrder(other) > 0)
            .sort(compareOrder)
            .forEach((other, i) => other.style.setProperty('--drawerOrder', String(i + 1)));
        next = others.filter(other => drawerOrder(other) > 0).length + 1;
    }
    el.style.setProperty('--drawerOrder', String(next));
    if (savedOrderRestored) saveOrder();
}

function saveOrder() {
    const order = orderedLayers().filter(el => el.id && drawerOrder(el) > 0).sort(compareOrder).map(el => el.id);
    setViewState(SAVED_ORDER_KEY, order);
}

export function restoreLayerOrder() {
    let saved = viewState(SAVED_ORDER_KEY, []);
    if (!Array.isArray(saved)) saved = [];
    orderedLayers().filter(el => el.id && isVisible(el))
        .map((el, i) => ({ el, savedIndex: saved.indexOf(el.id), i }))
        .sort((a, b) => a.savedIndex - b.savedIndex || a.i - b.i)
        .forEach(({ el }) => raiseDrawer(el));
    savedOrderRestored = true;
    saveOrder();
}

/**
 * @param {Element[]} candidates
 * @returns {Element | undefined}
 */
export function frontmostOf(candidates) {
    return candidates.reduce((best, el) => (!best || drawerOrder(el) >= drawerOrder(best) ? el : best), undefined);
}

/**
 * @param {Element} el
 * @returns {boolean}
 */
export function isDrawerCovered(el) {
    return stackOn() && el instanceof HTMLElement && isVisible(el) && !isLayerInFront(el);
}

/**
 * @param {HTMLElement} el
 * @returns {boolean}
 */
function isVisible(el) {
    if (!el.isConnected || getComputedStyle(el).display === 'none') return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
}

/**
 * Each shown panel with the surfaces that belong to it just above it, then the surfaces outside every panel
 * @param {HTMLElement[]} ordered
 * @param {HTMLElement[]} open
 * @returns {HTMLElement[]}
 */
function visibleLayersBottomUp(ordered, open) {
    /** @type {Map<HTMLElement | null, HTMLElement[]>} */
    const byPanel = new Map();
    for (const surface of open) {
        const panel = panelOf(surface, open);
        byPanel.set(panel, [...(byPanel.get(panel) ?? []), surface]);
    }
    return [
        ...ordered.filter(isVisible).sort(compareOrder).flatMap(panel => [panel, ...(byPanel.get(panel) ?? [])]),
        ...(byPanel.get(null) ?? []),
    ];
}

/**
 * Whether an element paints its own box: a background, a shadow, a border, or replaced content (an image, a video, a
 * canvas), as the zoomed avatar shows nothing but its image
 * @param {HTMLElement} el
 * @param {CSSStyleDeclaration} style
 * @returns {boolean}
 */
function paintsItself(el, style) {
    if (el.matches(REPLACED_SELECTOR)) return true;
    const seen = (/** @type {string} */ color) => !/^(transparent|rgba\(.*,\s*0\))$/.test(color);
    return seen(style.backgroundColor) || style.backgroundImage !== 'none' || style.boxShadow !== 'none'
        || (style.backdropFilter || 'none') !== 'none'
        || ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style[`border${side}Width`]) > 0 && seen(style[`border${side}Color`]));
}

/**
 * What an element paints: its box, if it paints one, with what its positioned children paint, which can lie outside
 * it; else what its children paint, though its box is empty (an empty popover holding positioned children)
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {boolean} whole
 * @param {number} [depth]
 * @param {Set<HTMLElement>} [painters] gets each element whose box is in the answer
 * @param {boolean} [byVisibility] whether a child made invisible counts as not shown; else only its display does
 * @returns {Rect[]}
 */
function paintedBoxes(el, box, whole, depth = 4, painters, byVisibility = true) {
    const style = getComputedStyle(el);
    const empty = box.width === 0 || box.height === 0;
    const own = !empty && (whole || depth === 0 || paintsItself(el, style));
    if (own) painters?.add(el);
    if (whole || depth === 0) return own ? [roundedBox(el, box, style)] : [];
    const children = [...el.children].flatMap((child) => {
        if (!(child instanceof HTMLElement) || !child.checkVisibility({ visibilityProperty: byVisibility })) return [];
        if (own && !['absolute', 'fixed'].includes(getComputedStyle(child).position)) return [];
        return paintedBoxes(child, child.getBoundingClientRect(), false, depth - 1, painters, byVisibility);
    });
    return own ? [roundedBox(el, box, style), ...children] : children;
}

/**
 * What a panel paints: its box, if it paints one; else what its children paint, shown or not: a panel's visibility is
 * the stack's (stackCovered)
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {Set<HTMLElement>} [painters] gets each child whose box is in the answer
 * @returns {Rect[]}
 */
function panelBoxes(el, box, painters) {
    const style = getComputedStyle(el);
    return paintsItself(el, style) ? [roundedBox(el, box, style)] : paintedBoxes(el, box, false, 4, painters, false);
}

/**
 * The elements a surface, or a panel that paints no box of its own, paints with, whose size is watched: one can change
 * size, appear or go inside it, without its own box changing
 * @type {Set<HTMLElement>}
 */
let watchedParts = new Set();

/** @param {Set<HTMLElement>} parts */
function watchParts(parts) {
    for (const el of watchedParts) if (!parts.has(el)) sizeWatcher?.unobserve(el);
    for (const el of parts) if (!watchedParts.has(el)) sizeWatcher?.observe(el);
    watchedParts = parts;
}

/**
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {CSSStyleDeclaration} [style]
 * @returns {Rect}
 */
function roundedBox(el, box, style = getComputedStyle(el)) {
    const length = (/** @type {string} */ value, /** @type {number} */ side) =>
        Math.min(side / 2, value.endsWith('%') ? parseFloat(value) * side / 100 : parseFloat(value) || 0);
    /** @param {string} value */
    const corner = (value) => {
        const [x, y = x] = value.split(' ');
        return /** @type {[number, number]} */ ([length(x, box.width), length(y, box.height)]);
    };
    const radii = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(corner);
    return { top: box.top, right: box.right, bottom: box.bottom, left: box.left, radii };
}

/**
 * @param {Rect} box where the holes can be
 * @param {Rect[]} covers
 * @param {Rect} [origin] what the holes are measured from, if not the box's corner
 * @returns {Rect[]}
 */
function holesIn(box, covers, origin = box) {
    /** @type {Rect[]} */
    const out = [];
    for (const c of covers) {
        const top = Math.max(box.top, c.top) - origin.top;
        const bottom = Math.min(box.bottom, c.bottom) - origin.top;
        const left = Math.max(box.left, c.left) - origin.left;
        const right = Math.min(box.right, c.right) - origin.left;
        if (bottom <= top || right <= left) continue;
        if (!c.radii) {
            out.push({ top, right, bottom, left });
            continue;
        }
        const inTop = c.top >= box.top;
        const inBottom = c.bottom <= box.bottom;
        const inLeft = c.left >= box.left;
        const inRight = c.right <= box.right;
        const radii = [inTop && inLeft, inTop && inRight, inBottom && inRight, inBottom && inLeft]
            .map((inside, i) => (inside ? c.radii[i] : /** @type {[number, number]} */ ([0, 0])));
        out.push({ top, right, bottom, left, radii });
    }
    return out;
}

/**
 * @param {HTMLElement} el
 * @returns {boolean}
 */
function clearLayer(el) {
    setHoles(el, HOLE_SOURCE, []);
    const wasCovered = el.classList.contains('stackCovered');
    if (wasCovered) el.classList.remove('stackCovered');
    delete el.dataset.stackCut;
    cut.delete(el);
    return wasCovered;
}

/**
 * A top-bar drawer reaching past the chat's column on both sides
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {DOMRect | null} chatBox
 * @returns {boolean}
 */
function isFullscreenDrawer(el, box, chatBox) {
    return !!chatBox && el.matches(STACK_DRAWER_SELECTOR) && box.left < chatBox.left - 1 && box.right > chatBox.right + 1;
}

/**
 * Cuts a panel where covers are. It is hidden whole when everything it paints is covered but slivers
 * (`uncoveredPieces`).
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {Rect[]} painted
 * @param {Rect[][]} layersAbove what each layer above it paints
 * @param {DOMRect[] | null} hideIfSplit
 * @returns {boolean}
 */
function cutLayer(el, box, painted, layersAbove, hideIfSplit) {
    const covers = layersAbove.flat();
    const rects = holesIn(box, covers);
    if (rects.length === 0) return clearLayer(el);
    setHoles(el, HOLE_SOURCE, rects);
    const covered = painted.every(part => uncoveredPieces(part.right - part.left, part.bottom - part.top, holesIn(part, covers)) === 0)
        || (!!hideIfSplit && isSplitByOne(box, layersAbove.map(layer => holesIn(box, layer)), holesIn(box, hideIfSplit)));
    const before = el.classList.contains('stackCovered');
    el.classList.toggle('stackCovered', covered);
    el.dataset.stackCut = 'true';
    cut.add(el);
    return before !== covered;
}

/**
 * Cuts a surface where covers are, anywhere in the window: what it paints can lie outside its own box. It is hidden
 * whole when everything it paints is covered.
 * @param {HTMLElement} el
 * @param {DOMRect} box
 * @param {Rect[]} covers
 * @returns {boolean}
 */
function cutSurface(el, box, covers) {
    const window = { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
    const rects = holesIn(window, covers, box);
    if (rects.length === 0) return clearLayer(el);
    setHoles(el, HOLE_SOURCE, rects, { top: -box.top, left: -box.left, right: innerWidth - box.left, bottom: innerHeight - box.top });
    const covered = paintedBoxes(el, box, false).every(part => unionArea(holesIn(part, covers))
        >= (part.right - part.left) * (part.bottom - part.top) - 0.5);
    const before = el.classList.contains('stackCovered');
    el.classList.toggle('stackCovered', covered);
    el.dataset.stackCut = 'true';
    cut.add(el);
    return before !== covered;
}

/**
 * @param {DOMRect} box
 * @param {Rect[][]} layers the holes each layer above makes in it
 * @param {Rect[]} alsoHidden
 * @returns {boolean} whether some one layer leaves its visible part in more than one piece
 */
function isSplitByOne(box, layers, alsoHidden) {
    return layers.some(holes => holes.length > 0 && uncoveredPieces(box.width, box.height, [...holes, ...alsoHidden]) > 1);
}

/**
 * @param {HTMLElement[]} ordered
 */
function raiseAppearedLayers(ordered) {
    for (const el of ordered) {
        const visible = isVisible(el);
        const frontedWhileHidden = hiddenOrder.has(el) && hiddenOrder.get(el) !== drawerOrder(el);
        if (visible && !wasVisible.has(el) && !frontedWhileHidden) raiseDrawer(el);
        if (visible) {
            wasVisible.add(el);
        } else {
            wasVisible.delete(el);
            hiddenOrder.set(el, drawerOrder(el));
        }
    }
}

/**
 * @param {HTMLElement[]} ordered
 */
function keepEditedLayersInFront(ordered) {
    for (const el of ordered) {
        const editing = isEditing(el);
        if (!editing && wasEditing.has(el)) raiseDrawer(el);
        if (editing) wasEditing.add(el); else wasEditing.delete(el);
    }
}

function updateDrawerStack() {
    const ordered = orderedLayers();
    raiseAppearedLayers(ordered);
    keepEditedLayersInFront(ordered);
    let changed = false;
    const main = mainArea();
    if (!clipOn()) {
        for (const el of [...cut]) changed = clearLayer(el) || changed;
        if (main) setHoles(main, HOLE_SOURCE, []);
        watchParts(new Set());
    } else {
        const open = openSurfaces();
        const surfaceSet = new Set(open);
        const bottomUp = visibleLayersBottomUp(ordered, open);
        const visibleLayers = new Set(bottomUp);
        /** @type {Set<HTMLElement>} */
        const parts = new Set();
        for (const el of [...cut]) {
            if (!visibleLayers.has(el)) changed = clearLayer(el) || changed;
        }
        const chat = document.getElementById(CHAT_TAB_ID);
        const chatBox = chat?.checkVisibility() ? chat.getBoundingClientRect() : null;
        const bar = document.getElementById('top-settings-holder');
        const barBoxes = bar ? [bar.getBoundingClientRect()] : [];
        /** @type {{ el: HTMLElement, covers: Rect[] }[]} */
        const above = [];
        for (let i = bottomUp.length - 1; i >= 0; i--) {
            const el = bottomUp[i];
            const box = el.getBoundingClientRect();
            const layersAbove = above.filter(a => !el.contains(a.el) || surfaceSet.has(a.el)).map(a => a.covers);
            const painted = surfaceSet.has(el) ? paintedBoxes(el, box, false, 4, parts) : panelBoxes(el, box, parts);
            changed = (surfaceSet.has(el)
                ? cutSurface(el, box, layersAbove.flat())
                : cutLayer(el, box, painted, layersAbove, isFullscreenDrawer(el, box, chatBox) ? barBoxes : null)) || changed;
            if (!el.classList.contains('stackCovered')) above.push({ el, covers: painted });
        }
        // Cut, never hidden whole: hiding it would take focus from the chat's input
        if (main) setHoles(main, HOLE_SOURCE, holesIn(main.getBoundingClientRect(), above.flatMap(a => a.covers)));
        watchParts(parts);
    }
    if (changed) onVisibilityChanged();
}

/**
 * @param {HTMLElement} el
 * @param {HTMLElement[]} [ordered]
 * @returns {boolean}
 */
function isLayerInFront(el, ordered = orderedLayers()) {
    if (!isVisible(el)) return false;
    const painted = panelBoxes(el, el.getBoundingClientRect());
    return !ordered.some(other => other !== el && !el.contains(other) && isVisible(other) && compareOrder(el, other) < 0
        && painted.some(part => holesIn(part, panelBoxes(other, other.getBoundingClientRect())).length > 0));
}

/** @returns {HTMLElement[]} */
function allLayers() {
    return [...orderedLayers(), ...openSurfaces()];
}

/**
 * @param {HTMLElement[]} layers
 * @returns {string}
 */
function boxesKey(layers) {
    return layers.filter(el => isVisible(el) || surfaces.has(el)).flatMap(el => {
        const box = el.getBoundingClientRect();
        return surfaces.has(el) ? paintedBoxes(el, box, false) : [box];
    }).map(r => `${r.left},${r.top},${r.right},${r.bottom}`).join(';');
}

/**
 * @param {HTMLElement} el
 * @returns {boolean}
 */
function isAnimating(el) {
    return el.getAnimations({ subtree: false })
        .some(a => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
}

let lastBoxes = '';

function scheduleUpdate() {
    if (frame) return;
    frame = requestAnimationFrame(function step() {
        updateDrawerStack();
        const layers = allLayers();
        const boxes = boxesKey(layers);
        const moving = boxes !== lastBoxes || layers.some(el => el.isConnected && isAnimating(el));
        lastBoxes = boxes;
        frame = moving ? requestAnimationFrame(step) : 0;
    });
}

/**
 * The panel an input went to: the one it is in, or the one the surface it is in belongs to
 * @param {EventTarget | null} target
 * @returns {HTMLElement | null}
 */
function orderedLayerOf(target) {
    if (!(target instanceof Element)) return null;
    const open = openSurfaces();
    const surface = open.findLast(el => el.contains(target));
    if (surface) return panelOf(surface, open);
    return /** @type {HTMLElement | null} */ (target.closest(ORDERED_SELECTOR));
}

/**
 * Hears a popover or dialog opening or closing. Opening, it goes on top of the surfaces open, as the browser puts it on
 * top of the top layer.
 * @param {Event} event
 */
function onToggle(event) {
    const el = event.target;
    if (!(el instanceof HTMLElement) || !el.matches('[popover], dialog')) return;
    if (event instanceof ToggleEvent && event.type === 'beforetoggle' && event.newState === 'open') {
        surfaces.delete(el);
        surfaces.set(el, event.source instanceof Element ? event.source : null);
        sizeWatcher?.observe(el);
    } else if (event.type === 'close' || (event instanceof ToggleEvent && event.type === 'toggle' && event.newState === 'closed')) {
        removeSurface(el);
    }
    if (!sizeWatcher) return;
    drawerStackChanged();
}

function onScroll() {
    if (surfaces.size > 0) scheduleUpdate();
}

/**
 * @param {Event} event
 */
function onUserInput(event) {
    if (!event.isTrusted || !stackOn()) return;
    if (event instanceof KeyboardEvent && ['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
    const layer = orderedLayerOf(event.target);
    if (!layer || !isVisible(layer)) return;
    if (!orderedLayers().includes(layer)) drawerLayersChanged();
    const visibleAbove = orderedLayers().filter(other => other !== layer && isVisible(other) && compareOrder(layer, other) < 0);
    if (visibleAbove.length === 0) return;
    onFront(layer);
    drawerStackChanged();
}

export function drawerStackChanged() {
    updateDrawerStack();
    scheduleUpdate();
}

/**
 * Puts a panel (a floating panel, a dragged-out avatar) on the page. Panels come only this way, so the stack knows them
 * without watching the page; a removed panel needs no call, as its size watcher reports it. What floats over panels
 * (menus, tooltips, cards, toasts) is a popover or a dialog, which the browser tells the stack of.
 * @param {HTMLElement} layer
 * @param {Element} [parent]
 */
export function addLayer(layer, parent = document.body) {
    parent.append(layer);
    drawerLayersChanged();
}

function drawerLayersChanged() {
    if (!sizeWatcher) return;
    found = null;
    observeLayers();
    drawerStackChanged();
}

let sizeWatcher = /** @type {ResizeObserver | null} */ (null);
function observeLayers() {
    if (!sizeWatcher) return;
    sizeWatcher.disconnect();
    for (const el of [...allLayers(), ...watchedParts, mainArea()]) if (el) sizeWatcher.observe(el);
}

/**
 * @param {() => void} visibilityChanged
 * @param {(el: HTMLElement) => void} [front]
 */
export function initDrawerStack(visibilityChanged, front) {
    onVisibilityChanged = visibilityChanged;
    onFront = el => (front && el.matches(STACK_DRAWER_SELECTOR) ? front(el) : raiseDrawer(el));
    sizeWatcher = new ResizeObserver(() => { if (!frame) drawerStackChanged(); });
    for (const el of /** @type {HTMLElement[]} */ ([...document.querySelectorAll(OPEN_SELECTOR)])) surfaces.set(el, null);
    observeLayers();
    document.addEventListener('beforetoggle', onToggle, true);
    document.addEventListener('toggle', onToggle, true);
    document.addEventListener('close', onToggle, true);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('pointerdown', onUserInput, true);
    document.addEventListener('keydown', onUserInput, true);
    window.addEventListener('resize', drawerStackChanged);
    for (const el of orderedLayers()) {
        if (isVisible(el)) wasVisible.add(el); else hiddenOrder.set(el, drawerOrder(el));
    }
    updateDrawerStack();
}
