import { createEffect, createSignal, onSettled } from 'solid-js';
import { dismiss } from '@pterror/interact-list/dismiss';
import { popover } from '@pterror/interact-list/popover';
import { useUi } from '../context.ts';

export type Box = { left: number; top: number; right: number; bottom: number };
export type Anchor = { getBoundingClientRect(): Box };

// `source` is newer than the pinned DOM type declarations.
interface AnchoredPopover extends HTMLElement {
    showPopover(options?: { source?: HTMLElement }): void;
}

// `start`: below, left-aligned. `end`: below, right-aligned. `right`: to the right, top-aligned.
export type Align = 'start' | 'end' | 'right';

export type FloatOptions = {
    anchor: () => Anchor | undefined;
    close: () => void;
    align?: Align;
    // Extra elements where a press doesn't close it, e.g. its toggle button.
    also?: () => (Element | undefined)[];
    // false: skip `FLOATING_CLASS`, for elements containing their own framed panels.
    framed?: boolean;
};

// Frame styling for floating menus and panels (public/style.css); `st-float` only positions.
export const FLOATING_CLASS = 'st-floating';
const FLOAT_CLASS = 'st-float';

const GAP = 6;
const EDGE = 8;

// Position of the element's top-left corner, clamped to the viewport with `EDGE` px margin.
function placedAt(anchor: Box, element: HTMLElement, align: Align): Box {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    let x = align === 'end' ? anchor.right - width : align === 'right' ? anchor.right + GAP : anchor.left;
    let y = align === 'right' ? anchor.top : anchor.bottom + GAP;
    x = Math.max(EDGE, Math.min(x, window.innerWidth - width - EDGE));
    if (y + height > window.innerHeight - EDGE && align !== 'right') y = Math.max(EDGE, anchor.top - GAP - height);
    y = Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE));
    return { left: x, top: y, right: x, bottom: y };
}

// Shows `element()` as a popover at `anchor()` while the calling component is mounted; calls `close` on an outside
// press or Escape. With focus inside, Escape is its focus-action cancel (after any field inside it). With focus
// elsewhere (e.g. the field that opened it), a capture-phase command handles Escape before the field and the old
// page's drawers. Both consume the key, so dismiss's fallback Escape doesn't also fire.
export function float(element: () => HTMLElement | undefined, options: FloatOptions) {
    const { commands, focusActions, t } = useUi();
    onSettled(() => {
        const el = element();
        if (el?.isConnected !== true) return;
        el.classList.add(FLOAT_CLASS);
        if (options.framed !== false) el.classList.add(FLOATING_CLASS);
        const align = options.align ?? 'start';
        const point: Anchor = {
            getBoundingClientRect: () => {
                const anchor = options.anchor()?.getBoundingClientRect() ?? { left: 0, top: 0, right: 0, bottom: 0 };
                return placedAt(anchor, el, align);
            },
        };
        const stopShowing = popover({
            element: el,
            anchor: point,
            open: { get: () => true, watch: () => () => undefined },
            side: 'right',
        });
        // `side: 'right'` places the corner at the box's right/top, and placedAt returns a zero-size box at the corner.
        const stopDismissing = dismiss({
            elements: [el, ...(options.also?.() ?? []).filter((e): e is Element => e !== undefined)],
            setOpen: (open) => {
                if (!open) options.close();
            },
        });
        const detach = focusActions.attach(el, {
            cancel: () => {
                options.close();
            },
        });
        const unregister = commands.register(
            [
                {
                    id: 'popover.close',
                    hidden: true,
                    label: t('Close the menu'),
                    category: t('Panels'),
                    keys: ['Escape'],
                    typing: true,
                    when: () => !el.contains(document.activeElement),
                    run: () => {
                        options.close();
                    },
                },
            ],
            { capture: true, everywhere: true },
        );
        return () => {
            unregister();
            detach();
            stopDismissing();
            stopShowing();
        };
    });
}

export { hostPopoversInModals } from './modal-host.ts';

// Ref that shows its element as a manual popover in the top layer while mounted, reopening with each new `source()`.
// Handles the ref receiving a new element (e.g. a `Show` remounting). Positioning and closing are the caller's. Hidden
// on cleanup so `hostPopoversInModals` moves it back to its original parent first.
export function inTopLayer(source?: () => HTMLElement | undefined) {
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined);
    createEffect(
        () => ({ element: element(), from: source?.() }),
        ({ element, from }) => {
            if (element?.isConnected !== true) return;
            if (element.matches(':popover-open')) element.hidePopover();
            (element as AnchoredPopover).showPopover(from ? { source: from } : {});
            return () => {
                if (element.matches(':popover-open')) element.hidePopover();
            };
        },
    );
    return (el: HTMLElement) => {
        el.popover = 'manual';
        setElement(el);
    };
}
