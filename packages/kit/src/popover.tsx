import { createUniqueId, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { LevelContext } from './layout.tsx';
import { TextView } from './text.tsx';
import { drawChild } from './view.ts';
import type { Anchor, PopoverProps } from './api.ts';

/** The anchor for `element`, for old code that opens a popover against it. */
export const anchorOf = (element: HTMLElement): Anchor => element as unknown as Anchor;
const elementOf = (anchor: Anchor | undefined): HTMLElement | null =>
    anchor === undefined ? null : (anchor as unknown as HTMLElement);

// The gap kept between the popover and the window's edges, and below its anchor, in CSS pixels.
const MARGIN = 8;
const GAP = 4;

/**
 * A non-modal panel over the page, open while it is drawn, against `anchor`: the browser's light-dismiss popover
 * (`popover="auto"`), as interact's non-modal popup has no anchor but its own button. Focus goes into it as it
 * opens and back to the anchor as it closes, if it was inside; style.css makes it a bottom sheet when narrow.
 */
export function Popover(props: PopoverProps): JSX.Element {
    const title = createUniqueId();
    let panel: HTMLElement | undefined;
    onSettled(() => {
        const shown = panel;
        if (!shown) return;
        const anchor = elementOf(props.anchor);
        const place = () => {
            const box = anchor?.isConnected === true ? anchor.getBoundingClientRect() : null;
            const left = box?.left ?? (window.innerWidth - shown.offsetWidth) / 2;
            const top = (box?.bottom ?? MARGIN * 2) + GAP;
            const x = Math.max(MARGIN, Math.min(left, window.innerWidth - shown.offsetWidth - MARGIN));
            const y = Math.max(MARGIN, Math.min(top, window.innerHeight - shown.offsetHeight - MARGIN));
            shown.style.setProperty('--st-popover-x', `${x}px`);
            shown.style.setProperty('--st-popover-y', `${y}px`);
        };
        shown.showPopover();
        place();
        shown.focus();
        const resized = new ResizeObserver(place);
        resized.observe(shown);
        window.addEventListener('resize', place);
        document.addEventListener('scroll', place, true);
        return () => {
            resized.disconnect();
            window.removeEventListener('resize', place);
            document.removeEventListener('scroll', place, true);
            if (shown.contains(document.activeElement) && anchor?.isConnected === true) anchor.focus();
        };
    });
    return (
        <section
            ref={(element: HTMLElement) => (panel = element)}
            data-kit="popover"
            popover="auto"
            tabindex={-1}
            aria-labelledby={title}
            onToggle={(event: ToggleEvent) => {
                if (event.newState === 'closed') props.onClose();
            }}
        >
            <header data-part="header">
                <h2 id={title} data-part="title">
                    <TextView text={props.title} />
                </h2>
                <Button label={text`Close`} icon="close" iconOnly onPress={() => props.onClose()} />
            </header>
            <div data-part="body">
                <LevelContext value={2}>{drawChild(props.children)}</LevelContext>
            </div>
        </section>
    );
}
