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

// Null while the view holds another request's cards.
export const cardsFor = (view: CardView | undefined, cardRequest: CardRequest): HoverCard[] | null =>
    view !== undefined && sameRequest(view.cardRequest, cardRequest) ? view.cards : null;

// e.g. “Ilse”; “Ilse” and “ledger”; “a”, “b” and “c”.
export function quotedList(keys: string[], and: string): string {
    const quoted = keys.map((key) => `“${key}”`);
    if (quoted.length < 2) return quoted.join('');
    return `${quoted.slice(0, -1).join(', ')} ${and} ${quoted.at(-1) ?? ''}`;
}

// Sentence naming the keys that activated the entry for the requested reply; null if no reply or no keys.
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

// Renders "kind: target · kind: target".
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

// Shared entry presentation, plus the triggering keys when a reply was requested.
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

// The entry a hovered element shows: from an entry `card`, or a `word` naming it in a text.
export type Pointed = { book: string; entry: string; element: HTMLElement; from: 'word' | 'card' };

// `side`: card position relative to its element: beside a card, below or above a word.
type Hovered = {
    pointed: Pointed;
    cardRequest: CardRequest;
    side: 'right' | 'left' | 'below' | 'above';
    left: number;
    top: number;
    width: number;
    height: number;
};

// Gap (px) the card's box bridges to its element, so the pointer can cross between them.
const BRIDGE = 8;
const EDGE = 16;

// Interactive elements; hovering one doesn't count as moving into a card over it.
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

// Hover cards for entry cards and names in text; each watched element's `find` says which entry it shows. Opens after
// the app's hover intent delay, beside a card or below a word, never over it. Until the pointer enters it, the card is
// pointer-transparent: hovering another card or ACTIONABLE element closes it (starting that one's delay), and clicks go
// through. Once entered, it stays open while hovered (so the preview scrolls) and closes on leave.
// Disabled on phones (tap opens instead) and during drags (it would cover the drop target); an open card closes when
// either starts.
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
        onHover: show,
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
        // Watches `element` until the returned stop is called; `find` maps a hovered target to its entry.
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
