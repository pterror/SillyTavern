// A modal dialog belongs to the tab it was opened in, named by a string. Switching away from that tab parks the dialog
// and showing the tab again shows it again; switching never cancels it. Parking closes it with its `close` event kept
// from every listener, because the dialog's owner reads `close` as its answer, and a modal left open would keep the
// shown tab inert. A parked dialog is also kept from display, since styles like `.popup` display a closed dialog. A
// dialog opened since the last input stays where it is: that input may be the one switching tabs.

type Held = {
    owner: string;
    // The count of inputs as it opened.
    input: number;
    // While parked, its own inline `display`, given back as it shows again.
    parked: { display: string; priority: string } | null;
    // The `close` events of parking still to come, which are kept from its listeners.
    muted: number;
};

const asked = new WeakSet<HTMLDialogElement>();

// A dialog drawn outside every tab's body by page code (`ask`) belongs to the tab of the input that asked it.
export function askedByInput(dialog: HTMLDialogElement) {
    asked.add(dialog);
}

export type TabDialogs = {
    // The owners whose tabs are in sight now; given again whenever they change.
    inSight(owners: ReadonlySet<string>): void;
    stop(): void;
};

// `tabOf`: the page tab whose body holds an element, or null. `old`: the owner of every other dialog, the old page's.
export function parkTabDialogs(
    document: Document,
    tabOf: (element: Element) => string | null,
    old: string,
): TabDialogs {
    const view = document.defaultView!;
    // In the order they first opened, which is the order they are shown again in.
    const held = new Map<HTMLDialogElement, Held>();
    let inputs = 0;
    let lastTab = old;
    let shown: ReadonlySet<string> = new Set();

    // A popover outside every tab's body (the palette, a menu) acts for the tab the input before it was in.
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
    // On the window, so that it runs before every other listener of the event.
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
