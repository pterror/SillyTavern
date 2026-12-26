import type { FocusActions } from '@st/page/focus-actions';
import { ENTRY_NAME } from './entry-names.ts';

/** What a card shows. */
export type Shown = { entries: { book: string; entry: string }[]; reply: null; latest: false };

/** What the names of entries in texts open. */
export type EntryPorts = {
    open: (book: string, entry: string) => void;
    /** Shows the entry's card at its name. */
    peek: (name: HTMLElement, shown: Shown) => void;
    /** The same, on a phone. */
    tap: (name: HTMLElement, shown: Shown) => void;
    /** `to`: what the pointer went to. */
    unpeek: (to: EventTarget | null) => void;
};

/** Where cards are a sheet and there is no hovering; as in public/css/mobile-styles.css. */
const isPhone = () => matchMedia('screen and (max-width: 1000px)').matches;

const nameAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(`.${ENTRY_NAME}`) : null;

function entryOf(name: HTMLElement): { book: string; entry: string } | null {
    const entry = name.querySelector('[data-thing]')?.getAttribute('data-thing') ?? null;
    const book = name.dataset['world'];
    return entry === null || book === undefined ? null : { book, entry };
}

/** The names of entries in texts open their entry, and show its card while the pointer is on them. */
export function entryLinks(ports: EntryPorts, focusActions: FocusActions): void {
    const open = (name: HTMLElement) => {
        const found = entryOf(name);
        if (found !== null) ports.open(found.book, found.entry);
    };
    const peek = (name: HTMLElement, how: 'peek' | 'tap') => {
        const found = entryOf(name);
        if (found !== null) ports[how](name, { entries: [found], reply: null, latest: false });
    };
    document.addEventListener('click', (event) => {
        const name = nameAt(event.target);
        if (name === null) return;
        event.preventDefault();
        if (isPhone()) peek(name, 'tap');
        else open(name);
    });
    document.addEventListener('mouseover', (event) => {
        const name = nameAt(event.target);
        if (name !== null && !isPhone()) peek(name, 'peek');
    });
    document.addEventListener('mouseout', (event) => {
        if (nameAt(event.target) !== null) ports.unpeek(event.relatedTarget);
    });
    const focused = () => nameAt(document.activeElement);
    focusActions.attach(document.body, {
        when: () => focused() !== null,
        activate() {
            const name = focused();
            if (name !== null) open(name);
        },
    });
}
