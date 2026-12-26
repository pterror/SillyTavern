import { hoverIntent } from '@pterror/interact-list/hover-intent';
import type { Macro, Pills } from './pills.ts';

/** In ms. */
const REST = 300;
/** In px. */
const GAP = 4;

type Box = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

/** Null for an element that isn't in the window or not drawn. */
function boxOf(element: Element): Box | null {
    if (!element.checkVisibility()) return null;
    const box = element.getClientRects()[0];
    if (box === undefined) return null;
    const isInWindow = box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
    return isInWindow ? box : null;
}

/** Whether a point is in the box around both, so that the pointer can go from one to the other. */
const isAmong = ({ clientX: x, clientY: y }: PointerEvent, one: Box, other: Box): boolean =>
    x >= Math.min(one.left, other.left) &&
    x <= Math.max(one.right, other.right) &&
    y >= Math.min(one.top, other.top) &&
    y <= Math.max(one.bottom, other.bottom);

/** Tells of a name's pill the pointer rests on. What it tells of a group can be scrolled, so the pointer can go there. */
export function pillTooltips(pills: Pills): void {
    const tooltip = document.createElement('div');
    tooltip.className = 'macro-tooltip';
    tooltip.popover = 'manual';
    tooltip.role = 'tooltip';
    document.body.append(tooltip);
    let shown: Element | null = null;
    /** Not told of until the pointer comes back to it. */
    let pressed: Element | null = null;
    let frame = 0;

    const pillOf = (target: EventTarget | null) => {
        const pill = target instanceof Element ? target.closest('.macro-pill') : null;
        const macro = pill === null ? undefined : pills.macroOf(pill);
        return pill === null || macro === undefined ? null : { pill, macro };
    };

    const hide = () => {
        shown = null;
        cancelAnimationFrame(frame);
        if (tooltip.matches(':popover-open')) tooltip.hidePopover();
    };
    /** Each frame, as anything may scroll. */
    const place = () => {
        const box = shown === null ? null : boxOf(shown);
        if (box === null) {
            hide();
            return;
        }
        const { width, height } = tooltip.getBoundingClientRect();
        const middle = (box.left + box.right) / 2;
        const above = box.top - height - GAP;
        const left = `${Math.min(Math.max(GAP, middle - width / 2), innerWidth - width - GAP)}px`;
        const top = `${above >= GAP ? above : box.bottom + GAP}px`;
        if (tooltip.style.left !== left) tooltip.style.left = left;
        if (tooltip.style.top !== top) tooltip.style.top = top;
        frame = requestAnimationFrame(place);
    };
    const show = ({ pill, macro }: { pill: Element; macro: Macro }) => {
        if (pill === shown || pill === pressed) return;
        hide();
        shown = pill;
        pills.describe(tooltip, macro);
        tooltip.showPopover();
        place();
    };

    hoverIntent({
        element: document,
        delay: REST,
        itemOf(target) {
            const found = pillOf(target);
            return found === null ? undefined : { key: found };
        },
        onHover: show,
    });
    document.addEventListener('pointermove', (event) => {
        const pill = pillOf(event.target)?.pill ?? null;
        if (pill !== pressed) pressed = null;
        if (shown === null || pill === shown) return;
        const box = boxOf(shown);
        const canEnter = tooltip.querySelector('.macro-people') !== null;
        if (box === null || !canEnter || !isAmong(event, box, tooltip.getBoundingClientRect())) hide();
    });
    document.addEventListener('pointerleave', hide);
    document.addEventListener(
        'pointerdown',
        (event) => {
            if (event.target instanceof Node && tooltip.contains(event.target)) return;
            pressed = pillOf(event.target)?.pill ?? null;
            hide();
        },
        true,
    );
}
