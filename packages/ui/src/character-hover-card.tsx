import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { hoverIntent } from '@pterror/interact-list/hover-intent';
import type { HoverCard } from '@st/characters/protocol';
import { Name, RelativeTime, UserText } from '@st/kit';
import { toElement, viewOf } from '@st/kit/host';
import type { Client } from '@st/page/client';
import { inTopLayer } from '@st/page/popover';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { voice } from '@st/protocol/voice';

// On an element that shows a character: its id. The space between those with the same parent belongs to them.
const CARD_OF = 'data-character-card';

// In pixels.
const WIDTH = 440;
const GAP = 8;
const EDGE = 16;

type Shown = { card: HoverCard; character: string; item: HTMLElement; left: number; width: number; top: number };

const itemAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(`[${CARD_OF}]`) : null;

/** Beside the item, or beside the pointer where the item is too wide for that. */
function placed(item: HTMLElement, pointerX: number): Pick<Shown, 'left' | 'width' | 'top'> {
    const at = item.getBoundingClientRect();
    const width = Math.min(WIDTH, window.innerWidth - 2 * EDGE);
    const fits = (left: number) => left >= EDGE && left + width <= window.innerWidth - EDGE;
    const sides = [at.right + GAP, at.left - GAP - width, pointerX + 3 * GAP, pointerX - 3 * GAP - width];
    const left = sides.find(fits) ?? Math.max(EDGE, window.innerWidth - EDGE - width);
    return { left, width, top: Math.max(0, at.top - EDGE) };
}

/**
 * The card of the character the mouse rests on, for the whole window. While one is open, the next character pointed at
 * has its card without the wait. The pointer goes through the card. A press, a key or scrolling its list closes it, and what was
 * pressed shows none until the pointer was elsewhere.
 */
export function CharacterHoverCard(props: { client: () => Client; t: (text: Text) => string }) {
    const [shown, setShown] = createSignal<Shown | null>(null);
    let item: HTMLElement | null = null;
    let pressed: HTMLElement | null = null;
    let pointerX = 0;
    const close = () => {
        item = null;
        setShown(null);
    };
    const open = async (to: HTMLElement) => {
        const character = to.getAttribute(CARD_OF);
        if (to === item || to === pressed || character === null) return;
        item = to;
        const answer = await props.client().send('characters.card', { character });
        if (item !== to) return;
        // No card without an answer: opening the character says what is wrong with it.
        if (!answer.ok || !to.isConnected) {
            close();
            return;
        }
        setShown({ card: answer.outcome as HoverCard, character, item: to, ...placed(to, pointerX) });
    };
    const stopIntent = hoverIntent({
        element: document,
        itemOf: (target) => {
            const at = itemAt(target);
            return at === null ? undefined : { key: at };
        },
        onHover: (at) => {
            if (window.matchMedia('(hover: hover)').matches) void open(at);
        },
    });
    const moved = (event: PointerEvent) => {
        pointerX = event.clientX;
        const at = itemAt(event.target);
        if (at !== pressed) pressed = null;
        if (item === null || at === item) return;
        if (at !== null) void open(at);
        else if (event.target !== item.parentElement) close();
    };
    const press = (event: PointerEvent) => {
        pressed = itemAt(event.target);
        close();
    };
    const leave = (event: PointerEvent) => {
        if (event.relatedTarget === null) close();
    };
    const scrolled = (event: Event) => {
        if (item !== null && event.target instanceof Node && event.target.contains(item)) close();
    };
    document.addEventListener('pointermove', moved, true);
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerout', leave, true);
    document.addEventListener('keydown', close, true);
    document.addEventListener('scroll', scrolled, true);
    onCleanup(() => {
        stopIntent();
        document.removeEventListener('pointermove', moved, true);
        document.removeEventListener('pointerdown', press, true);
        document.removeEventListener('pointerout', leave, true);
        document.removeEventListener('keydown', close, true);
        document.removeEventListener('scroll', scrolled, true);
    });
    // The list can change under a pointer that rests.
    createEffect(shown, (now) => {
        const parent = now?.item.parentElement;
        if (!now || !parent) return;
        const observer = new MutationObserver(() => {
            if (!now.item.isConnected || now.item.getAttribute(CARD_OF) !== now.character) close();
        });
        observer.observe(parent, { childList: true, subtree: true, attributeFilter: [CARD_OF] });
        return () => observer.disconnect();
    });

    const Card = ({ of }: { of: Shown }) => {
        const { card, character } = of;
        return (
            <div
                class="character-hover"
                aria-hidden="true"
                ref={inTopLayer()}
                style={{ left: `${of.left}px`, width: `${of.width}px` }}
            >
                {/* Gives way when the card needs the height. */}
                <div style={{ flex: `0 1 ${of.top}px` }} />
                <div class="st-floating character-hover-card">
                    <div class="character-hover-about">
                        <div class="character-hover-name">
                            {toElement(viewOf(Name, { name: card.name, thing: character }))}
                        </div>
                        <Show when={card.tags.length > 0}>
                            <div class="tags tags_inline">
                                <For each={card.tags}>
                                    {(tag) => (
                                        <span class="tag">
                                            <span class="tag_name">
                                                {toElement(viewOf(Name, { name: tag.name, thing: tag.thing }))}
                                            </span>
                                        </span>
                                    )}
                                </For>
                            </div>
                        </Show>
                        <Show when={card.last}>
                            {(last) => (
                                <div>
                                    <small>
                                        {props.t(text`Last message`)}
                                        <Show when={last().date}>
                                            {(date) => <> · {toElement(viewOf(RelativeTime, { at: date() }))}</>}
                                        </Show>
                                    </small>
                                    <div class="character-hover-said">
                                        {last().name}: {last().text}
                                    </div>
                                </div>
                            )}
                        </Show>
                        <Show when={card.notes !== ''}>
                            <div class="character-hover-notes">
                                {toElement(
                                    viewOf(UserText, {
                                        source: card.notes,
                                        voice: voice({
                                            reads: 'notes',
                                            names: card.names,
                                            present: [card.file],
                                            scope: { character, speaker: null, persona: null, user: null },
                                        }),
                                    }),
                                )}
                            </div>
                        </Show>
                    </div>
                </div>
            </div>
        );
    };
    return (
        <Show when={shown()} keyed>
            {(now) => <Card of={now} />}
        </Show>
    );
}
