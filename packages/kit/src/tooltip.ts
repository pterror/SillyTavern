// The name of a control that shows only an icon or a picture, or whose name is drawn cut short, drawn beside it while it
// is pointed at or focused by a key. One element serves the page, a popover, so that it is in the top layer: no
// scrolling part cuts it off, and what treats popovers (the cut-out behind overlays) treats it. A control costs nothing
// until then: it only carries a mark.

/** On what draws the control's content; its value is nothing, or `CUT`. The name shown is `nameOf`'s. */
export const TIP = 'data-tip';
/** The mark's value on a control that draws its name: the name is shown only while that is cut short. */
export const CUT = 'cut';

const MARKED = `[${TIP}]`;
// What the pointer is on and the name is drawn beside: the mark may be on a part of it.
const CONTROL = 'button, [role="tab"]';
// The control's name where it is drawn but unseen; else its `aria-label` names it.
const NAME = '[data-part="label"], [data-part="title"]';
// A control showing what it opened (a menu) doesn't show its name over that.
const EXPANDED = '[aria-expanded="true"]';
// Without popovers (an older browser), the name is a fixed box that `hidden` takes away.
const HAS_POPOVERS = typeof HTMLElement.prototype.showPopover === 'function';
const isOpen = (tip: HTMLElement) => HAS_POPOVERS && tip.matches(':popover-open');
const isDrawn = (control: Element) =>
    control.isConnected && (!('checkVisibility' in control) || control.checkVisibility());
/** Between the control and its name, and the least between the name and the window's edge; in px. */
const GAP = 4;

type Shown = { readonly marked: Element; readonly control: Element; by: 'pointer' | 'focus' };

const installed = new WeakSet<Document>();

// Empty: there is none to show.
function nameOf({ marked, control }: Shown): string {
    const drawn = marked.querySelector(NAME);
    const isCut = drawn !== null && drawn.scrollWidth > drawn.clientWidth;
    if (marked.getAttribute(TIP) === CUT && !isCut) return '';
    return (drawn?.textContent ?? control.getAttribute('aria-label') ?? '').trim();
}

/** The marked control `target` is in or on, if any. */
function controlAt(target: EventTarget | null): Pick<Shown, 'marked' | 'control'> | null {
    if (!(target instanceof Element)) return null;
    const control = target.closest(CONTROL);
    const marked = target.closest(MARKED) ?? control?.querySelector(MARKED) ?? null;
    if (marked === null) return null;
    // What the control opened is drawn in it (a menu button's menu) and is no part of it: an item there isn't the
    // button. Focus comes to one while the menu is being shown, when no other popover can be.
    const opened = target.closest('[popover]');
    if (opened !== null && marked.contains(opened)) return null;
    return { marked, control: control ?? marked.querySelector(CONTROL) ?? marked };
}

/** Shows the names of the document's marked controls from now on; once per document, whoever asks. */
export function showTips(document: Document = globalThis.document): void {
    if (installed.has(document)) return;
    installed.add(document);
    const window = document.defaultView!;
    let tip: HTMLElement | null = null;
    let shown: Shown | null = null;
    let frame = 0;

    const hide = () => {
        shown = null;
        window.cancelAnimationFrame(frame);
        frame = 0;
        if (tip === null) return;
        if (isOpen(tip)) tip.hidePopover();
        tip.hidden = true;
    };
    // Each frame while shown: the control may move, scroll away, go, or be named anew.
    const place = () => {
        frame = 0;
        if (shown === null || tip === null) return;
        const { control } = shown;
        const name = nameOf(shown);
        const hasOpened = control.closest(EXPANDED) !== null || control.querySelector(EXPANDED) !== null;
        if (name === '' || !isDrawn(control) || hasOpened) {
            hide();
            return;
        }
        if (tip.textContent !== name) tip.textContent = name;
        const at = control.getBoundingClientRect();
        const { width, height } = tip.getBoundingClientRect();
        const { innerWidth, innerHeight } = window;
        const middle = (at.left + at.right) / 2;
        const left = Math.max(GAP, Math.min(middle - width / 2, innerWidth - width - GAP));
        const below = at.bottom + GAP;
        const top = below + height + GAP > innerHeight ? at.top - height - GAP : below;
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
        frame = window.requestAnimationFrame(place);
    };
    const show = (next: Shown) => {
        if (nameOf(next) === '') return;
        shown = next;
        if (tip === null) {
            tip = document.createElement('div');
            tip.dataset['kit'] = 'tooltip';
            // The control is named to assistive technology already.
            tip.setAttribute('aria-hidden', 'true');
            tip.setAttribute('popover', 'manual');
            document.body.append(tip);
        }
        tip.hidden = false;
        tip.textContent = nameOf(next);
        // Shown again, it is above what opened meanwhile.
        if (isOpen(tip)) tip.hidePopover();
        if (HAS_POPOVERS) tip.showPopover();
        window.cancelAnimationFrame(frame);
        place();
    };

    document.addEventListener('pointerover', (event) => {
        const at = controlAt(event.target);
        if (at === null || at.control === shown?.control) return;
        show({ ...at, by: 'pointer' });
    });
    document.addEventListener('pointerout', (event) => {
        if (shown?.by !== 'pointer') return;
        const to = event.relatedTarget;
        if (to instanceof Node && (shown.control.contains(to) || shown.marked.contains(to))) return;
        const focused = controlAt(document.activeElement);
        // Focused by a key, it goes on showing its name.
        if (focused?.control === shown.control && document.activeElement?.matches(':focus-visible') === true)
            shown.by = 'focus';
        else hide();
    });
    // A press does what the name told of; over a menu it opens, the name would be in the way.
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('focusin', (event) => {
        const at = controlAt(event.target);
        if (at === null || !(event.target as Element).matches(':focus-visible')) return;
        show({ ...at, by: 'focus' });
    });
    document.addEventListener('focusout', () => {
        if (shown?.by === 'focus') hide();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hide();
    });
}
