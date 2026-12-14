import { For, Show, createSignal, onCleanup } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { inTopLayer } from '@st/page/popover';
import { hoverIntent } from '@pterror/interact-list/hover-intent';
import { CARD_VIEW } from '../protocol.ts';
import type { CardRequest, CardView, EntryAt, HoverCard } from '../protocol.ts';
import { EntryContent } from './EntryContent.tsx';
import { useWb } from './context.ts';
import { PHONE } from './layout.ts';
import { loadedView } from './views.ts';
import { fill } from './format.ts';

export const CARD_WIDTH = 640;
const CARD_HEIGHT_GUESS = 480;

const sameRequest = (one: CardRequest | null, other: CardRequest): boolean =>
    one !== null &&
    one.reply === other.reply &&
    one.entries.length === other.entries.length &&
    one.entries.every((at, i) => {
        const theirs = other.entries[i];
        return theirs !== undefined && at.book === theirs.book && at.entry === theirs.entry;
    });

// The cards the view holds for `cardRequest`, or null while it holds another request's.
export const cardsFor = (view: CardView | undefined, cardRequest: CardRequest): HoverCard[] | null =>
    view !== undefined && sameRequest(view.cardRequest, cardRequest) ? view.cards : null;

// “Ilse”, “Ilse” and “ledger”, “a”, “b” and “c”.
export function quotedList(keys: string[], and: string): string {
    const quoted = keys.map((key) => `“${key}”`);
    if (quoted.length < 2) return quoted.join('');
    return `${quoted.slice(0, -1).join(', ')} ${and} ${quoted.at(-1) ?? ''}`;
}

// What brought the card's entry into the reply it was asked about, as a sentence; null when it wasn't asked or nothing did.
export function triggeredBySentence(
    card: HoverCard,
    reply: 'latest' | 'other',
    t: (text: string) => string,
): string | null {
    const keys = card.triggeredBy;
    if (keys === null || keys.length === 0) return null;
    const sentence =
        reply === 'latest' ? t('Activated by ${0} in the last reply') : t('Activated by ${0} in that reply');
    return fill(sentence, quotedList(keys, t('and')));
}

// "kind: target · kind: target".
export function RelationsPath(props: { card: HoverCard; class: string }) {
    return (
        <Show when={props.card.relations.length > 0}>
            <span class={props.class}>
                <For each={props.card.relations}>
                    {(relation, at) => (
                        <>
                            {at() > 0 ? ' · ' : ''}
                            {relation.kindName ?? ''}: {relation.target?.text ?? ''}
                        </>
                    )}
                </For>
            </span>
        </Show>
    );
}

// One entry's shared presentation and, when the card
// was asked about a reply, what brought it into that reply.
export function HoverItem(props: { card: HoverCard; reply: 'latest' | 'other' }) {
    const { t } = useUi();
    return (
        <>
            <div class="wb-hover-content">
                <RelationsPath card={props.card} class="wb-hover-path" />
                <Show when={props.card.moreRelations > 0}>
                    <span class="wb-hover-path">
                        {fill(t('+${0} more relationships'), String(props.card.moreRelations))}
                    </span>
                </Show>
                <EntryContent entry={props.card} />
                <Show when={triggeredBySentence(props.card, props.reply, t)}>
                    {(said) => <span class="wb-hover-reason">{said()}</span>}
                </Show>
            </div>
        </>
    );
}

// What a pointed-at element shows the card of: an entry's `card`, or a `word` naming it in a text.
export type Pointed = { book: string; entry: string; element: HTMLElement; from: 'word' | 'card' };

// `side`: where the card is from the element it is of: beside a card, under or over a word.
type Hovered = {
    pointed: Pointed;
    cardRequest: CardRequest;
    side: 'right' | 'left' | 'below' | 'above';
    left: number;
    top: number;
    width: number;
    height: number;
};

// The gap the card's box bridges between the element and the card, so the pointer can move from one to the other.
const BRIDGE = 8;
const EDGE = 16;

// What the pointer can do something with, so it doesn't count as moving into a card over it.
const ACTIONABLE =
    'a[href], button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="checkbox"], [contenteditable], [tabindex]:not([tabindex="-1"])';

function placed(pointed: Pointed): Omit<Hovered, 'pointed' | 'cardRequest'> {
    const at = pointed.element.getBoundingClientRect();
    const width = Math.min(CARD_WIDTH, window.innerWidth - 2 * EDGE) + BRIDGE;
    if (pointed.from === 'card') {
        const side = window.innerWidth - EDGE - at.right >= width ? 'right' : at.left - EDGE >= width ? 'left' : null;
        if (side !== null) {
            const top = Math.max(EDGE, Math.min(at.top, window.innerHeight - EDGE - CARD_HEIGHT_GUESS));
            const height = Math.min(CARD_HEIGHT_GUESS, window.innerHeight - EDGE - top);
            return { side, left: side === 'right' ? at.right : at.left - width, top, width, height };
        }
    }
    const left = Math.max(EDGE, Math.min(at.left - 12, window.innerWidth - width - EDGE));
    const below = window.innerHeight - at.bottom;
    const over = at.top;
    const side = below < CARD_HEIGHT_GUESS && over > below ? 'above' : 'below';
    const height = Math.max(80, Math.min(CARD_HEIGHT_GUESS, (side === 'above' ? over : below) - EDGE));
    return { side, left, top: side === 'above' ? at.top : at.bottom, width, height };
}

// The card of what the pointer rests on: an entry's card or a name in a text, each watched element saying what it is
// of. It opens once the pointer rests (the app's hover intent), beside a card or under a word, never over it. Until
// the pointer moves into it from what it is of, it lets the pointer through: moving onto another card or anything
// actionable closes it (and that one's own wait starts), and a click goes to what is under it. Moved into, it stays
// open while the pointer is in it, so its preview can be scrolled, and closes as the pointer leaves it.
// Pointing shows no card on a phone, where a tap opens instead, nor while a card is dragged, where it would cover what
// the drag points at; a card pointed at before either goes with the change.
export function hoverCards() {
    const { client } = useTab();
    const wb = useWb();
    const view = loadedView<CardView>(client, CARD_VIEW);
    const [hovered, setHovered] = createSignal<Hovered | null>(null);
    const [entered, setEntered] = createSignal(false);
    const phone = window.matchMedia(PHONE);
    const [onPhone, setOnPhone] = createSignal(phone.matches);
    const close = () => {
        setHovered(null);
        setEntered(false);
    };
    const layoutChanged = () => {
        setOnPhone(phone.matches);
        if (phone.matches) close();
    };
    phone.addEventListener('change', layoutChanged);
    onCleanup(() => phone.removeEventListener('change', layoutChanged));
    let box: HTMLElement | undefined;
    const fromElement = inTopLayer(() => hovered()?.pointed.element);
    const watched = new Map<Element, (target: Element) => Pointed | null>();
    const pointedAt = (target: EventTarget | null): Pointed | null => {
        if (!(target instanceof Element) || box?.contains(target) === true) return null;
        for (let at: Element | null = target; at; at = at.parentElement) {
            const find = watched.get(at);
            if (find) return find(target);
        }
        return null;
    };
    const show = (pointed: Pointed) => {
        if (onPhone() || wb.drag.activeDrag() !== null || hovered()?.pointed.element === pointed.element) return;
        const cardRequest: CardRequest = {
            entries: [{ book: pointed.book, entry: pointed.entry } satisfies EntryAt],
            reply: null,
        };
        setEntered(false);
        setHovered({ pointed, cardRequest, ...placed(pointed) });
        void wb.act('worldbuilding.showCard', cardRequest);
    };
    const stopIntent = hoverIntent({
        element: document,
        itemOf: (target) => {
            const pointed = pointedAt(target);
            return pointed ? { key: pointed } : undefined;
        },
        to: show,
    });
    const moved = (event: PointerEvent) => {
        const at = hovered();
        const target = event.target;
        if (!at || !(target instanceof Element)) return;
        if (box?.contains(target) === true || at.pointed.element.contains(target)) return;
        const rect = box?.getBoundingClientRect();
        const inBox =
            rect !== undefined &&
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom;
        if (inBox && !entered() && pointedAt(target) === null && target.closest(ACTIONABLE) === null) {
            setEntered(true);
            return;
        }
        close();
    };
    const left = (event: PointerEvent) => {
        if (event.relatedTarget === null) close();
    };
    document.addEventListener('pointermove', moved, true);
    document.addEventListener('pointerout', left, true);
    onCleanup(() => {
        stopIntent();
        document.removeEventListener('pointermove', moved, true);
        document.removeEventListener('pointerout', left, true);
    });
    const pointedCard = () => {
        const at = onPhone() || wb.drag.activeDrag() !== null ? null : hovered();
        const card = at ? cardsFor(view(), at.cardRequest)?.[0] : undefined;
        return at && card ? { at, card } : null;
    };
    const Card = () => (
        <Show when={pointedCard()}>
            {(both) => (
                <div
                    ref={(element) => {
                        box = element;
                        fromElement(element);
                    }}
                    class={['wb-hover-at', `wb-hover-${both().at.side}`, { 'wb-hover-entered': entered() }]}
                    style={{
                        left: `${both().at.left}px`,
                        top: `${both().at.top}px`,
                        width: `${both().at.width}px`,
                    }}
                >
                    <button
                        type="button"
                        class="st-floating wb-hover"
                        style={{ 'max-height': `${both().at.height}px` }}
                        onClick={() => {
                            close();
                            wb.open(both().card.entry);
                        }}
                    >
                        <HoverItem card={both().card} reply="other" />
                    </button>
                </div>
            )}
        </Show>
    );
    return {
        // Shows the card of what `find` says the pointer rests on in `element`, until the returned stop.
        watch: (element: HTMLElement, find: (target: Element) => Pointed | null): (() => void) => {
            watched.set(element, find);
            return () => {
                watched.delete(element);
                const at = hovered();
                if (at && element.contains(at.pointed.element)) close();
            };
        },
        hide: close,
        Card,
    };
}
