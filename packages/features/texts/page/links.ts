import type { FocusActions } from '@st/page/focus-actions';
import { ENTRY_NAME } from './entry-names.ts';
import { TRIGGER_WORDS, triggeredAt } from './trigger-marks.ts';

type EntryAt = { book: string; entry: string };

/** What a card shows. `reply`: the one it says of which words set the entries off, if any; `latest`: its line's last. */
export type Shown = { entries: EntryAt[]; reply: string | null; latest: boolean };

/** What the names of entries in texts open, and the words that set entries off. */
export type EntryPorts = {
    open: (book: string, entry: string) => void;
    /** Shows the entries' card at the words. */
    peek: (words: HTMLElement, shown: Shown) => void;
    /** The same, on a phone. */
    tap: (words: HTMLElement, shown: Shown) => void;
    /** `to`: what the pointer went to. */
    unpeek: (to: EventTarget | null) => void;
    /** The last reply of the line that `words` are in, if it is known which entries it used. */
    lastReply: (words: HTMLElement) => string | null;
    /** Of the entries `reply` used, those at the places `at` that are still there. */
    used: (reply: string, at: readonly number[]) => Promise<readonly EntryAt[]>;
    /** Shows all the entries `reply` used, at the words. */
    openUsed: (words: HTMLElement, reply: string) => void;
};

/** Where cards are a sheet and there is no hovering; as in public/css/mobile-styles.css. */
const isPhone = () => matchMedia('screen and (max-width: 1000px)').matches;

/** The innermost name or trigger words: a name in words that set an entry off counts as the name. */
const wordsAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(`.${ENTRY_NAME}, .${TRIGGER_WORDS}`) : null;

const isName = (words: HTMLElement) => words.classList.contains(ENTRY_NAME);

function entryOf(name: HTMLElement): EntryAt | null {
    const entry = name.querySelector('[data-thing]')?.getAttribute('data-thing') ?? null;
    const book = name.dataset['world'];
    return entry === null || book === undefined ? null : { book, entry };
}

/**
 * The names of entries in texts, and the words that set entries off, open their entry and show its card while the
 * pointer is on them. Words that set off several open the list of all that the reply used.
 */
export function entryLinks(ports: EntryPorts, focusActions: FocusActions): void {
    const open = async (words: HTMLElement) => {
        if (isName(words)) {
            const named = entryOf(words);
            if (named !== null) ports.open(named.book, named.entry);
            return;
        }
        const { reply, entries } = triggeredAt(words);
        const [only] = entries.length === 1 ? await ports.used(reply, entries) : [];
        if (only === undefined) ports.openUsed(words, reply);
        else ports.open(only.book, only.entry);
    };
    // Counts what was pointed at: a card that arrives after the pointer has left isn't shown.
    let pointed = 0;
    const peek = async (words: HTMLElement, how: 'peek' | 'tap') => {
        const now = ++pointed;
        if (isName(words)) {
            const named = entryOf(words);
            const reply = ports.lastReply(words);
            if (named !== null) ports[how](words, { entries: [named], reply, latest: reply !== null });
            return;
        }
        const { reply, entries, isLatest } = triggeredAt(words);
        const used = await ports.used(reply, entries);
        if (now === pointed && words.isConnected) ports[how](words, { entries: [...used], reply, latest: isLatest });
    };
    document.addEventListener('click', (event) => {
        const words = wordsAt(event.target);
        if (words === null) return;
        event.preventDefault();
        void (isPhone() ? peek(words, 'tap') : open(words));
    });
    document.addEventListener('mouseover', (event) => {
        const words = wordsAt(event.target);
        if (words !== null && !isPhone()) void peek(words, 'peek');
    });
    document.addEventListener('mouseout', (event) => {
        if (wordsAt(event.target) === null) return;
        pointed++;
        ports.unpeek(event.relatedTarget);
    });
    const focused = () => wordsAt(document.activeElement);
    focusActions.attach(document.body, {
        when: () => focused() !== null,
        activate() {
            const words = focused();
            if (words !== null) void open(words);
        },
    });
}
