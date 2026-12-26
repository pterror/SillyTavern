import { attachActions, newUi } from './new-ui-page.js';

/** Matches the mobile-styles.css breakpoint, where peeks open on tap instead of hover. */
const isPhone = () => window.matchMedia('screen and (max-width: 1000px)').matches;

/**
 * @param {Element} name `.chat-name` element
 * @returns {{ book: string, entry: string } | null}
 */
function entryOf(name) {
    const entry = name.querySelector('[data-thing]')?.getAttribute('data-thing');
    const book = name.getAttribute('data-world');
    return entry && book ? { book, entry } : null;
}

/**
 * Shows the peek card for `name`: anchored on hover, or as a bottom sheet when `tapped`.
 * @param {HTMLElement} name `.chat-name` element
 * @param {boolean} tapped
 */
function peekAt(name, tapped) {
    const entry = entryOf(name);
    if (entry === null) return;
    const shown = { entries: [entry], reply: null, latest: false };
    if (tapped) newUi().worldbuilding.tap(name, shown);
    else newUi().worldbuilding.peek(name, shown);
}

/** @param {Element} name `.chat-name` element */
function openNamed(name) {
    const entry = entryOf(name);
    if (entry !== null) newUi().worldbuilding.openEntryAt(entry.book, entry.entry);
}

/** Lets the names of lorebook entries in message texts (chat-text/entry-names.js) open and peek at their entry. */
export function initEntryLinks() {
    $(document).on('click', '.mes_text .chat-name', function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (isPhone()) peekAt(this, true);
        else openNamed(this);
    });
    const focusedName = () => document.activeElement?.closest('.mes_text .chat-name') ?? null;
    attachActions(document.getElementById('sheld'), {
        when: () => focusedName() !== null,
        activate: () => openNamed(focusedName()),
    });
    $(document).on('mouseover', '.mes_text .chat-name', function (event) {
        const inner = event.target instanceof Element ? event.target.closest('.chat-name') : null;
        if (inner === this && !isPhone()) peekAt(this, false);
    });
    $(document).on('mouseout', '.mes_text .chat-name', function (event) {
        newUi().worldbuilding.unpeek(event.relatedTarget ?? null);
    });
}
