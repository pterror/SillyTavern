import { For, Show, createSignal, onSettled } from 'solid-js';
import type { Client } from '@st/page/client';
import { useUi } from '@st/page/context';
import { inTopLayer } from '@st/page/popover';
import { CARD_ENTRIES_AT_MOST, CARD_VIEW } from '../protocol.ts';
import type { CardRequest, CardView, EntryAt, HoverCard } from '../protocol.ts';
import { CARD_WIDTH, HoverItem, cardsFor } from './HoverCard.tsx';
import { loadedView } from './views.ts';
import { TextPortsProvider } from './Text.tsx';
import type { TextPorts } from './Text.tsx';

const CARD_HEIGHT_GUESS = 480;
const EDGE = 16;
// Pull distance (px) on the sheet's grab handle that closes it.
const SHEET_PULL_CLOSES = 60;

// `latest`: `reply` is the chat's last message; the card then says which keys activated the entries.
export type Peek = { entries: EntryAt[]; reply: string | null; latest: boolean };

// `sheet`: tapped on a phone, shown as a bottom sheet until closed; otherwise hovered, positioned by the word.
type ActiveCard = Peek & {
    word: HTMLElement;
    left: number;
    top: number;
    above: boolean;
    sheet: boolean;
    height: number;
};

const TAPPED_CLASS = 'wb-tapped';

// Hover cards for chat words that name or activated entries. On hover it stays while the word or card is hovered; on a
// phone tap it opens as a bottom sheet with Open. One showCard action per word; the hovered card's box extends to the
// word, so moving the pointer between them keeps it open.
export function chatCards(client: Client, text: TextPorts, open: (at: EntryAt) => void) {
    const view = loadedView<CardView>(client, CARD_VIEW);
    const [activeCard, setActiveCard] = createSignal<ActiveCard | null>(null);
    let box: HTMLElement | undefined;
    const requestOf = (peek: Peek): CardRequest => ({ entries: peek.entries, reply: peek.reply });

    const activate = (next: ActiveCard | null) => {
        activeCard()?.word.classList.remove(TAPPED_CLASS);
        if (next?.sheet === true) next.word.classList.add(TAPPED_CLASS);
        setActiveCard(next);
    };
    const show = (word: HTMLElement, wordPeek: Peek, sheet: boolean) => {
        const now = activeCard();
        if ((now?.word === word && now.sheet === sheet) || wordPeek.entries.length === 0) return;
        const entries = wordPeek.entries.slice(0, CARD_ENTRIES_AT_MOST);
        const at = word.getBoundingClientRect();
        const left = Math.max(EDGE, Math.min(at.left - 12, window.innerWidth - CARD_WIDTH - EDGE));
        const below = window.innerHeight - at.bottom;
        const above = below < CARD_HEIGHT_GUESS && at.top > below;
        const height = Math.max(80, Math.min(CARD_HEIGHT_GUESS, (above ? at.top : below) - 2 * EDGE));
        activate({ ...wordPeek, entries, word, left, top: above ? at.top : at.bottom, above, sheet, height });
        void client.send('worldbuilding.showCard', requestOf({ ...wordPeek, entries }));
    };
    const peek = (word: HTMLElement, wordPeek: Peek) => {
        if (activeCard()?.sheet === true) return;
        show(word, wordPeek, false);
    };
    const tap = (word: HTMLElement, wordPeek: Peek) => {
        show(word, wordPeek, true);
    };
    const unpeek = (to: EventTarget | null) => {
        const pointedWord = activeCard();
        if (!pointedWord || pointedWord.sheet) return;
        if (to instanceof Node && (box?.contains(to) === true || pointedWord.word.contains(to))) return;
        activate(null);
    };
    const pointedCards = () => {
        const at = activeCard();
        const cards = at ? cardsFor(view(), requestOf(at)) : null;
        return at && cards && cards.length > 0 ? { at, cards } : null;
    };
    const opened = (card: HoverCard) => {
        activate(null);
        open({ book: card.book, entry: card.entry });
    };
    const fromWord = inTopLayer(() => activeCard()?.word);

    const Card = () => (
        <TextPortsProvider value={text}>
            <Show when={pointedCards()}>
                {(both) => (
                    <Show
                        when={both().at.sheet}
                        fallback={
                            <div
                                ref={(element) => {
                                    box = element;
                                    fromWord(element);
                                }}
                                class={['wb-chat-card-at', { 'wb-hover-above': both().at.above }]}
                                style={{
                                    left: `${both().at.left}px`,
                                    top: `${both().at.top}px`,
                                }}
                                onMouseLeave={(event) => unpeek(event.relatedTarget)}
                            >
                                <div class="st-floating wb-chat-card" style={{ 'max-height': `${both().at.height}px` }}>
                                    <For each={both().cards}>
                                        {(card, at) => (
                                            <>
                                                <Show when={at() > 0}>
                                                    <div class="wb-chat-card-sep" />
                                                </Show>
                                                <button
                                                    type="button"
                                                    class="wb-chat-card-item"
                                                    onClick={() => opened(card)}
                                                >
                                                    <HoverItem
                                                        card={card}
                                                        reply={both().at.latest ? 'latest' : 'other'}
                                                    />
                                                </button>
                                            </>
                                        )}
                                    </For>
                                </div>
                            </div>
                        }
                    >
                        <Sheet
                            ref={fromWord}
                            cards={both().cards}
                            reply={both().at.latest ? 'latest' : 'other'}
                            onOpen={opened}
                            onClose={() => activate(null)}
                        />
                    </Show>
                )}
            </Show>
        </TextPortsProvider>
    );
    return { peek, tap, unpeek, Card };
}

function Sheet(props: {
    ref: (element: HTMLElement) => void;
    cards: HoverCard[];
    reply: 'latest' | 'other';
    onOpen: (card: HoverCard) => void;
    onClose: () => void;
}) {
    const { commands, t } = useUi();
    let pulledFrom: number | null = null;
    // Global, and ahead of a field's own Escape and the legacy page's drawers.
    onSettled(() =>
        commands.register(
            [
                {
                    id: 'worldbuilding.closeCard',
                    label: t('Close the card'),
                    category: t('Worldbuilding'),
                    keys: ['Escape'],
                    typing: true,
                    run: () => props.onClose(),
                },
            ],
            { capture: true, everywhere: true },
        ),
    );
    return (
        <div ref={props.ref} class="wb-chat-sheet-at">
            <div class="wb-chat-scrim" onClick={() => props.onClose()} />
            <div
                class="st-floating wb-chat-sheet"
                role="dialog"
                aria-label={props.cards[0]?.label.text}
                onTouchStart={(event) => (pulledFrom = event.touches[0]?.clientY ?? null)}
                onTouchEnd={(event) => {
                    const to = event.changedTouches[0]?.clientY;
                    if (pulledFrom !== null && to !== undefined && to - pulledFrom > SHEET_PULL_CLOSES) props.onClose();
                    pulledFrom = null;
                }}
            >
                <span class="wb-chat-sheet-grab" aria-hidden="true" />
                <For each={props.cards}>
                    {(card, at) => (
                        <>
                            <Show when={at() > 0}>
                                <div class="wb-chat-card-sep" />
                            </Show>
                            <HoverItem card={card} reply={props.reply} />
                            <button type="button" class="wb-chat-sheet-open" onClick={() => props.onOpen(card)}>
                                {t('Open')}
                            </button>
                        </>
                    )}
                </For>
            </div>
        </div>
    );
}
