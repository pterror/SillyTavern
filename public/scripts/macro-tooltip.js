import { macroDescription, macroPeopleCards, macroPersonCard } from './macro-pill.js';
import { unclippedSpace } from './util/unclipped-space.js';

const MACRO_TOOLTIP_ANCHOR = '[data-macro-source]';

const HOVER_DELAY = 300;
const GAP = 4;

/** @type {HTMLElement | null} */
let tooltip = null;
/** @type {Element | null} */
let hovered = null;
/** @type {Element | null} */
let underPointer = null;
/** @type {Element | null} */
let visibleFor = null;
let hoverTimer = 0;
let frame = 0;
let placed = '';

/**
 * @param {Element} el
 * @returns {Node[]}
 */
function tooltipContent(el) {
    const source = el.getAttribute('data-macro-source') ?? '';
    const person = el.getAttribute('data-macro-person');
    const people = el.getAttribute('data-macro-people');
    const description = macroDescription(el.getAttribute('data-macro-name'));
    if (person) return [macroPersonCard(JSON.parse(person), source), ...description];
    if (people) return [...macroPeopleCards(JSON.parse(people), source), ...description];
    const code = document.createElement('code');
    code.textContent = source;
    const note = el.getAttribute('data-macro-note');
    if (!note) return [code, ...description];
    const text = document.createElement('div');
    text.textContent = note;
    return [code, ...description, text];
}

/** @returns {boolean} True if the visible tooltip is scrollable, so it stays open while the pointer is over it. */
function holdsPointer() {
    return Boolean(visibleFor && tooltip?.querySelector('.macro-people'));
}

function tooltipElement() {
    if (!tooltip) {
        tooltip = document.createElement('div');
        tooltip.className = 'macro-tooltip';
        tooltip.popover = 'manual';
        tooltip.setAttribute('role', 'tooltip');
        document.body.append(tooltip);
    }
    return tooltip;
}

/**
 * @param {Element} el
 */
function visibleBox(el) {
    if (!el.isConnected) return null;
    const box = el.getClientRects()[0];
    if (!box || (box.width === 0 && box.height === 0)) return null;
    const space = unclippedSpace(el);
    const seen = box.right > space.left && box.left < space.right && box.bottom > space.top && box.top < space.bottom;
    return seen ? box : null;
}

function place() {
    frame = 0;
    const el = visibleFor;
    if (!el || !tooltip) return;
    const box = visibleBox(el);
    if (!box) {
        if (tooltip.matches(':popover-open')) tooltip.hidePopover();
    } else {
        if (!tooltip.matches(':popover-open')) tooltip.showPopover({ source: el });
        const { width, height } = tooltip.getBoundingClientRect();
        const left = Math.min(Math.max(GAP, (box.left + box.right) / 2 - width / 2), window.innerWidth - width - GAP);
        const top = box.top - height - GAP >= GAP ? box.top - height - GAP : box.bottom + GAP;
        const at = `${Math.round(left)},${Math.round(top)},${Math.round(width)},${Math.round(height)}`;
        if (at !== placed) {
            placed = at;
            tooltip.style.left = `${left}px`;
            tooltip.style.top = `${top}px`;
        }
    }
    frame = requestAnimationFrame(place);
}

function update() {
    const el = hovered;
    if (el === visibleFor) return;
    visibleFor = el;
    cancelAnimationFrame(frame);
    frame = 0;
    placed = '';
    const dom = tooltipElement();
    if (!el) {
        if (dom.matches(':popover-open')) dom.hidePopover();
        return;
    }
    for (const attribute of ['data-macro-name', 'data-macro-category']) {
        const value = el.getAttribute(attribute);
        if (value === null) dom.removeAttribute(attribute); else dom.setAttribute(attribute, value);
    }
    dom.replaceChildren(...tooltipContent(el));
    if (dom.matches(':popover-open')) dom.hidePopover();
    place();
}

/** @param {Element | null} el */
function hover(el) {
    if (el === underPointer) return;
    underPointer = el;
    clearTimeout(hoverTimer);
    if (!el) {
        const leave = () => {
            hovered = null;
            update();
        };
        if (holdsPointer()) hoverTimer = window.setTimeout(leave, HOVER_DELAY);
        else leave();
        return;
    }
    hoverTimer = window.setTimeout(() => {
        hovered = el;
        update();
    }, HOVER_DELAY);
}

export function initMacroTooltips() {
    document.addEventListener('pointerover', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        hover(target && holdsPointer() && tooltip?.contains(target) ? visibleFor : target?.closest(MACRO_TOOLTIP_ANCHOR) ?? null);
    });
    document.addEventListener('pointerout', (event) => {
        if (!event.relatedTarget) hover(null);
    });
    document.addEventListener('pointerdown', (event) => {
        if (!(event.target instanceof Node && tooltip?.contains(event.target))) hover(null);
    }, true);
}
