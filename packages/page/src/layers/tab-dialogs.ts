// Each modal dialog is owned by the tab it opened in. Hiding that tab parks the dialog; showing the tab reopens it.
// Switching tabs never cancels a dialog.
// - Parking calls `close()` but stops the resulting `close` event from reaching any listener: owners treat `close` as
//   the answer, and leaving the modal open would make the visible tab inert.
// - Parked dialogs also get `display: none !important`, since styles like `.popup` display closed dialogs.
// - A dialog opened after the latest input is not parked: that input may be the tab switch itself.

type Held = {
    owner: string;
    // Value of `inputs` when it opened.
    input: number;
    // Inline `display` saved while parked, restored on reopen.
    parked: { display: string; priority: string } | null;
    // Pending `close` events caused by parking, to be suppressed.
    muted: number;
};

const asked = new WeakSet<HTMLDialogElement>();

// Marks a dialog rendered outside any tab body (by `ask`) as owned by the tab of the latest input.
export function askedByInput(dialog: HTMLDialogElement) {
    asked.add(dialog);
}

export type TabDialogs = {
    // Call with the owners of the visible tabs whenever they change.
    inSight(owners: ReadonlySet<string>): void;
    stop(): void;
};

// `tabOf`: tab whose body contains the element, or null. `old`: owner of every other dialog (the old page).
export function parkTabDialogs(
    document: Document,
    tabOf: (element: Element) => string | null,
    old: string,
): TabDialogs {
    const view = document.defaultView!;
    // Insertion order is open order, which is also reopen order.
    const held = new Map<HTMLDialogElement, Held>();
    let inputs = 0;
    let lastTab = old;
    let shown: ReadonlySet<string> = new Set();

    // null for a popover outside every tab body (palette, menu), so input there keeps the previous `lastTab`.
    const regionOf = (target: Element): string | null => {
        const tab = tabOf(target);
        if (tab !== null) return tab;
        const dialog = target.closest('dialog');
        const owner = dialog instanceof HTMLDialogElement ? held.get(dialog)?.owner : undefined;
        if (owner !== undefined) return owner;
        return target.closest('[popover]') ? null : old;
    };
    const onInput = (event: Event) => {
        inputs++;
        if (event.target instanceof Element) lastTab = regionOf(event.target) ?? lastTab;
    };
    const onToggle = (event: Event) => {
        const dialog = event.target;
        if (!(dialog instanceof HTMLDialogElement) || !('newState' in event) || event.newState !== 'open') return;
        if (held.has(dialog) || !dialog.matches(':modal')) return;
        const owner = tabOf(dialog) ?? (asked.has(dialog) ? lastTab : old);
        held.set(dialog, { owner, input: inputs, parked: null, muted: 0 });
    };
    const onClose = (event: Event) => {
        const dialog = event.target;
        if (!(dialog instanceof HTMLDialogElement)) return;
        const state = held.get(dialog);
        if (!state) return;
        if (state.muted > 0) {
            state.muted--;
            event.stopImmediatePropagation();
            return;
        }
        if (!state.parked) held.delete(dialog);
    };

    view.addEventListener('pointerdown', onInput, true);
    view.addEventListener('keydown', onInput, true);
    document.addEventListener('toggle', onToggle, true);
    // Capture on the window so it runs before every other `close` listener.
    view.addEventListener('close', onClose, true);
    return {
        inSight(owners) {
            const before = shown;
            shown = owners;
            for (const [dialog, state] of held) {
                if (!dialog.isConnected) {
                    held.delete(dialog);
                    continue;
                }
                if (state.parked) {
                    if (!owners.has(state.owner)) continue;
                    dialog.style.setProperty('display', state.parked.display, state.parked.priority);
                    state.parked = null;
                    if (!dialog.open) dialog.showModal();
                } else if (dialog.open && before.has(state.owner) && !owners.has(state.owner) && state.input < inputs) {
                    const style = dialog.style;
                    state.parked = {
                        display: style.getPropertyValue('display'),
                        priority: style.getPropertyPriority('display'),
                    };
                    style.setProperty('display', 'none', 'important');
                    state.muted++;
                    dialog.close();
                }
            }
        },
        stop() {
            view.removeEventListener('pointerdown', onInput, true);
            view.removeEventListener('keydown', onInput, true);
            document.removeEventListener('toggle', onToggle, true);
            view.removeEventListener('close', onClose, true);
        },
    };
}
