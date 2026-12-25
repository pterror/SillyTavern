import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import { CARD_VIEW } from '../protocol.ts';
import type { CardRequest, CardView, HoverCard } from '../protocol.ts';
import { WbProvider } from './context.ts';
import type { Wb } from './context.ts';
import { hoverCards } from './HoverCard.tsx';
import { TextPortsProvider } from './Text.tsx';
import { testTextPorts } from './text-ports.testing.ts';

const cardOf = (label: HoverCard['label']): HoverCard => ({
    book: '1',
    entry: '7',
    label,
    title: null,
    picture: null,
    keys: [],
    settings: null,
    text: 'Bells ring at dusk.',
    relations: [],
    moreRelations: 0,
    textCut: false,
    triggeredBy: null,
});

const point = (target: Element) => {
    target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 0, clientY: 0 }));
    flush();
};

// Hovers a card until the intent delay passes. The fake client delivers the card view only after the showCard action
// resolves, as the server does. Two cards are watched; `other` is the second; `button` is a click target.
function hovered(label: HoverCard['label']) {
    vi.useFakeTimers();
    const [version, setVersion] = createSignal(0);
    const [cardView, setCardView] = createSignal<CardView | undefined>(undefined);
    const client: Client = {
        send: async () => ({ ok: true }),
        view: <T,>(key: string) => (() => (key === CARD_VIEW ? cardView() : undefined)) as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: (key) => (key === CARD_VIEW ? version() : 0),
    };
    const asked: CardRequest[] = [];
    const wb = {
        act: async (type: string, payload: unknown) => {
            if (type === 'worldbuilding.showCard') asked.push(payload as CardRequest);
            return { ok: true };
        },
        drag: { activeDrag: () => null },
    } as unknown as Wb;
    const host = document.createElement('div');
    document.body.append(host);
    let cards!: ReturnType<typeof hoverCards>;
    let card!: HTMLElement;
    let other!: HTMLElement;
    let button!: HTMLElement;
    let blank!: HTMLElement;
    const Probe = () => {
        cards = hoverCards();
        return (
            <>
                <div ref={(element) => (card = element)}>Ilse</div>
                <div ref={(element) => (other = element)}>Saltmarrow</div>
                <button type="button" ref={(element) => (button = element)}>
                    Rows
                </button>
                <div ref={(element) => (blank = element)} />
                <cards.Card />
            </>
        );
    };
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: untranslated }}>
                <TabProvider
                    value={{
                        id: 'tab',
                        session: () => 'page',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    <WbProvider value={wb}>
                        <TextPortsProvider value={testTextPorts}>
                            <Probe />
                        </TextPortsProvider>
                    </WbProvider>
                </TabProvider>
            </UiProvider>
        ),
        host,
    );
    flush();
    cards.watch(card, () => ({ book: '1', entry: '7', element: card, from: 'card' }));
    cards.watch(other, () => ({ book: '1', entry: '9', element: other, from: 'card' }));
    point(card);
    const beforeRest = asked.length;
    vi.runOnlyPendingTimers();
    flush();
    expect(asked).toHaveLength(beforeRest + 1);
    setCardView({ cardRequest: asked.at(-1) ?? null, cards: [cardOf(label)] });
    setVersion(1);
    flush();
    return {
        host,
        asked,
        beforeRest,
        other,
        button,
        blank,
        done: () => {
            dispose();
            host.remove();
            vi.useRealTimers();
        },
    };
}

test('the first hover shows the card, once the pointer rests', () => {
    const { host, asked, beforeRest, done } = hovered({ thing: '7', text: 'Ilse', labelKind: 'name' });
    try {
        expect(beforeRest).toBe(0);
        const at = host.querySelector<HTMLElement>('.wb-hover-at');
        expect(at).not.toBeNull();
        expect(at?.matches(':popover-open')).toBe(true);
        expect(asked).toEqual([{ entries: [{ book: '1', entry: '7' }], reply: null }]);
    } finally {
        done();
    }
});

test('a card lets the pointer through until it is moved into, and closes on another card or a button', () => {
    const first = hovered({ thing: '7', text: 'Ilse', labelKind: 'name' });
    try {
        const at = () => first.host.querySelector<HTMLElement>('.wb-hover-at');
        expect(at()?.classList.contains('wb-hover-entered')).toBe(false);
        point(first.other);
        expect(at()).toBeNull();
        vi.runOnlyPendingTimers();
        expect(first.asked.at(-1)).toEqual({ entries: [{ book: '1', entry: '9' }], reply: null });
    } finally {
        first.done();
    }
    const second = hovered({ thing: '7', text: 'Ilse', labelKind: 'name' });
    try {
        point(second.button);
        expect(second.host.querySelector('.wb-hover-at')).toBeNull();
    } finally {
        second.done();
    }
    const third = hovered({ thing: '7', text: 'Ilse', labelKind: 'name' });
    try {
        point(third.blank);
        expect(third.host.querySelector('.wb-hover-at')?.classList.contains('wb-hover-entered')).toBe(true);
    } finally {
        third.done();
    }
});

test('a card for an untitled entry has no title element', () => {
    const { host, done } = hovered({ thing: '7', text: 'Bells ring at dusk.', labelKind: 'excerpt' });
    try {
        expect(host.querySelector('.wb-hover')).not.toBeNull();
        expect(host.querySelector('.wb-entry-title')).toBeNull();
        expect(host.textContent).not.toContain('Untitled');
    } finally {
        done();
    }
});
