import { TRIGGER_WORDS } from './trigger-marks.ts';

/**
 * Elements with native click behavior, and what scripts open (`links.ts`). Only a details element's first summary toggles it.
 * https://html.spec.whatwg.org/multipage/dom.html#interactive-content
 */
const INTERACTIVE =
    `.${TRIGGER_WORDS}, ` +
    'a[href], [role="link"], audio[controls], video[controls], button, details > summary:first-of-type, embed, iframe, ' +
    'img[usemap], input:not([type="hidden" i]), label, select, textarea';

/** Whether something in `within` deals with a click on `target` itself. */
function isTaken(target: EventTarget | null, within: Element): boolean {
    const interactive = target instanceof Element ? target.closest(INTERACTIVE) : null;
    return interactive !== null && interactive !== within && within.contains(interactive);
}

type Caret = { readonly node: Node; readonly offset: number };

function caretAt({ clientX, clientY }: MouseEvent): Caret | null {
    // Safari has `caretPositionFromPoint` since 26.2.
    if ('caretPositionFromPoint' in document) {
        const at = document.caretPositionFromPoint(clientX, clientY);
        return at && { node: at.offsetNode, offset: at.offset };
    }
    const at = (document as Document).caretRangeFromPoint(clientX, clientY);
    return at && { node: at.startContainer, offset: at.startOffset };
}

/**
 * The offset in a text's source that a click was at: 0 beside the text, null where the click was the drawn text's own
 * (a link, a control, a selection made).
 */
export function positionPressed(
    event: MouseEvent,
    host: HTMLElement,
    positionAt: (node: Node, offset: number) => number | undefined,
): number | null {
    if (event.defaultPrevented) return null;
    if (event.type === 'click' && (window.getSelection()?.toString() ?? '') !== '') return null;
    if (isTaken(event.target, host)) return null;
    const caret = caretAt(event);
    return caret !== null && host.contains(caret.node) ? (positionAt(caret.node, caret.offset) ?? 0) : 0;
}
