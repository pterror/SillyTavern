/**
 * Elements with native click behavior, and links that scripts open. Only a details element's first summary toggles it.
 * https://html.spec.whatwg.org/multipage/dom.html#interactive-content
 */
const INTERACTIVE_CONTENT = 'a[href], [role="link"], audio[controls], video[controls], button, details > summary:first-of-type, embed, iframe, '
    + 'img[usemap], input:not([type="hidden" i]), label, select, textarea';

/**
 * @param {EventTarget | null} target Click target.
 * @param {Element} within Element with its own click handler.
 * @returns {boolean} True if interactive content at or above `target`, strictly inside `within`, handles the click.
 */
export function handledInside(target, within) {
    const interactive = target instanceof Element ? target.closest(INTERACTIVE_CONTENT) : null;
    return interactive !== null && interactive !== within && within.contains(interactive);
}
