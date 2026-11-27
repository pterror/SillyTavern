import { createEffect, createSignal, onSettled } from 'solid-js';
import { dismiss } from '@pterror/interact-list/dismiss';
import { popover } from '@pterror/interact-list/popover';
import { useUi } from '../context.ts';

export type Box = { left: number; top: number; right: number; bottom: number };
export type Anchor = { getBoundingClientRect(): Box };

// The browser's source option is newer than the pinned DOM declarations.
interface AnchoredPopover extends HTMLElement {
    showPopover(options?: { source?: HTMLElement }): void;
}

// `start`: under the anchor from its left edge; `end`: under it, ending at its right edge; `right`: beside it.
export type Align = 'start' | 'end' | 'right';

export type FloatOptions = {
    anchor: () => Anchor | undefined;
    close: () => void;
    align?: Align;
    // Elements a press on doesn't close it besides the element itself, such as the button that toggles it.
    also?: () => (Element | undefined)[];
    // false: the element holds framed panels of its own, so it isn't framed itself.
    framed?: boolean;
};

// The app's frame for floating menus and panels (public/style.css); `st-float` only places it.
export const FLOATING_CLASS = 'st-floating';
const FLOAT_CLASS = 'st-float';

const GAP = 6;
const EDGE = 8;

// The point the element's top-left corner goes to, kept inside the viewport.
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

// Shows `element()` as a popover against `anchor()` while the calling component is mounted, and calls `close` on a
// press outside it or on Escape. Escape with focus inside it is its Cancel, after that of a field in it; with focus
// elsewhere (the field it was opened from) it is a command run before the field's own and the old page's drawers.
// Either takes the key, so dismiss's own Escape, which closes on a key nothing took, doesn't run as well.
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
        // `side: 'right'` puts the corner at the point's right and top, which placedAt made the corner itself.
        const stopDismissing = dismiss({
            elements: [el, ...(options.also?.() ?? []).filter((e): e is Element => e !== undefined)],
            to: (open) => {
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

// A ref that shows its element as a manual popover, in the top layer, while it is mounted: opened from `source()` when
// it gives one, and opened again from each one it gives after. The ref may be given a new element, as when a `Show`
// mounts it again, and each is shown as it is mounted, whenever that is. Placing and closing it are the caller's. It is
// hidden before it goes, so a modal it was shown in gives it back to its place first (`hostPopoversInModals`).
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
