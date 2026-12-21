// Polyfills what happy-dom lacks: `showPopover`/`hidePopover` (firing `beforetoggle` first), the `:popover-open`
// selector, and `:modal` for a dialog opened with `showModal`.

const OPEN = 'data-test-popover-open';
const MODAL = 'data-test-modal';

const toggle = (element: HTMLElement, newState: 'open' | 'closed') =>
    element.dispatchEvent(
        Object.assign(new Event('beforetoggle'), { newState, oldState: newState === 'open' ? 'closed' : 'open' }),
    );

if (typeof HTMLElement.prototype.showPopover !== 'function') {
    const matches = Object.getOwnPropertyDescriptor(Element.prototype, 'matches')?.value as (
        this: Element,
        selectors: string,
    ) => boolean;
    Object.defineProperty(Element.prototype, 'matches', {
        configurable: true,
        writable: true,
        value(this: Element, selectors: string) {
            return matches.call(
                this,
                selectors.replaceAll(':popover-open', `[${OPEN}]`).replaceAll(':modal', `[${MODAL}]`),
            );
        },
    });
    HTMLElement.prototype.showPopover = function (this: HTMLElement) {
        // As browsers do: an element not in a document's tree (one still in a template's) can't be shown.
        if (!this.isConnected) throw new DOMException('Invalid on disconnected popover elements.', 'InvalidStateError');
        toggle(this, 'open');
        this.setAttribute(OPEN, '');
    };
    HTMLElement.prototype.hidePopover = function (this: HTMLElement) {
        toggle(this, 'closed');
        this.removeAttribute(OPEN);
    };
    const method = (name: 'showModal' | 'close') =>
        Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)?.value as (
            this: HTMLDialogElement,
            ...args: unknown[]
        ) => void;
    const showModal = method('showModal');
    const close = method('close');
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        showModal.call(this);
        this.setAttribute(MODAL, '');
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, value?: string) {
        this.removeAttribute(MODAL);
        close.call(this, value);
    };
}
