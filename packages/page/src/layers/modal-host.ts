// While a modal is open everything outside it is inert, top layer included, so popovers shown from outside would be
// unusable. Each popover opened while a modal is open is moved into the topmost modal, and moved back when it closes.
// If the modal closes or is removed first, the popover is moved back and reshown (into the next modal down, if any).

//
// A modal is a native dialog, or the kit's: a popover that makes what is outside it inert by attribute, among that
// popovers moved into a lower modal.

type Home = { parent: Node; next: Node | null; host: HTMLElement };

const MODALS = 'dialog, [aria-modal="true"][popover]';

const isModal = (element: Element): element is HTMLElement =>
    element instanceof HTMLDialogElement
        ? element.open && element.matches(':modal')
        : element.matches('[aria-modal="true"]:popover-open');

export function hostPopoversInModals(document: Document): () => void {
    const homes = new Map<HTMLElement, Home>();
    // Open sequence number per modal; one whose `toggle` hasn't fired yet counts as newest.
    const openedAt = new Map<HTMLElement, number>();
    let opened = 0;

    const topModal = (): HTMLElement | null => {
        let top: HTMLElement | null = null;
        let topAt = -1;
        for (const dialog of document.querySelectorAll(MODALS)) {
            if (!isModal(dialog)) continue;
            const at = openedAt.get(dialog) ?? Number.MAX_SAFE_INTEGER;
            if (at >= topAt) {
                top = dialog;
                topAt = at;
            }
        }
        return top;
    };

    const watching = new MutationObserver(() => release());

    const goHome = (element: HTMLElement) => {
        const home = homes.get(element);
        if (!home) return;
        homes.delete(element);
        if (homes.size === 0) watching.disconnect();
        if (!home.parent.isConnected) {
            element.remove();
            return;
        }
        home.parent.insertBefore(element, home.next?.parentNode === home.parent ? home.next : null);
    };

    // Moves back and reshows popovers whose modal closed or was removed. Forgets popovers their owner moved elsewhere.
    function release() {
        for (const [element, home] of [...homes]) {
            if (element.parentNode !== home.host) {
                homes.delete(element);
                continue;
            }
            if (home.host.isConnected && isModal(home.host)) continue;
            goHome(element);
            if (element.isConnected) element.showPopover();
        }
        if (homes.size === 0) watching.disconnect();
    }

    const onBeforeToggle = (event: Event) => {
        const element = event.target;
        if (!(element instanceof HTMLElement) || element instanceof HTMLDialogElement || !('newState' in event)) return;
        if (event.newState !== 'open') {
            goHome(element);
            return;
        }
        const modal = topModal();
        if (!modal || modal.contains(element) || element.contains(modal) || !element.parentNode) return;
        // Two of the kit's dialogs find their own order.
        if (element.ariaModal === 'true' && !(modal instanceof HTMLDialogElement)) return;
        if (homes.size === 0) watching.observe(document.documentElement, { childList: true, subtree: true });
        homes.set(element, { parent: element.parentNode, next: element.nextSibling, host: modal });
        modal.append(element);
        // As a lower modal's child, it was made inert when this one opened.
        element.inert = false;
    };
    const onToggle = (event: Event) => {
        const modal = event.target;
        if (!(modal instanceof HTMLElement) || !modal.matches(MODALS) || !('newState' in event)) return;
        if (event.newState === 'open') openedAt.set(modal, ++opened);
        else {
            openedAt.delete(modal);
            release();
        }
    };
    const onClose = (event: Event) => {
        if (!(event.target instanceof HTMLDialogElement)) return;
        openedAt.delete(event.target);
        release();
    };

    document.addEventListener('beforetoggle', onBeforeToggle, true);
    document.addEventListener('toggle', onToggle, true);
    document.addEventListener('close', onClose, true);
    return () => {
        document.removeEventListener('beforetoggle', onBeforeToggle, true);
        document.removeEventListener('toggle', onToggle, true);
        document.removeEventListener('close', onClose, true);
        watching.disconnect();
        for (const element of [...homes.keys()]) goHome(element);
    };
}
