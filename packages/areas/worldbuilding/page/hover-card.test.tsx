import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { UiProvider } from '@st/page/context';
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

// A client whose card view arrives only after the action that asks for it has been answered, as a server's does.
function hovered(label: HoverCard['label']) {
    const [version, setVersion] = createSignal(0);
    const [cardView, setCardView] = createSignal<CardView | undefined>(undefined);
    const client: Client = {
        send: async () => ({ ok: true }),
        view: <T,>(key: string) => (() => (key === CARD_VIEW ? cardView() : undefined)) as () => T | undefined,
        receive: () => {},
        reconnected: async () => {},
        reread: async () => {},
        version: (key) => (key === CARD_VIEW ? version() : 0),
    };
    let asked: CardRequest | null = null;
    const wb = {
        act: async (type: string, payload: unknown) => {
            if (type === 'worldbuilding.showCard') asked = payload as CardRequest;
            return { ok: true };
        },
        drag: { activeDrag: () => null },
    } as unknown as Wb;
    const host = document.createElement('div');
    document.body.append(host);
    let cards!: ReturnType<typeof hoverCards>;
    let word!: HTMLElement;
    const Probe = () => {
        cards = hoverCards();
        return (
            <>
                <span ref={(element) => (word = element)}>Ilse</span>
                <cards.Card />
            </>
        );
    };
    const dispose = render(
        () => (
            <UiProvider value={{ client, ...testCommands(), t: (text) => text }}>
                <WbProvider value={wb}>
                    <TextPortsProvider value={testTextPorts}>
                        <Probe />
                    </TextPortsProvider>
                </WbProvider>
            </UiProvider>
        ),
        host,
    );
    flush();
    cards.enter('1', '7', word, 'card');
    flush();
    expect(asked).not.toBeNull();
    setCardView({ cardRequest: asked, cards: [cardOf(label)] });
    setVersion(1);
    flush();
    return {
        host,
        done: () => {
            dispose();
            host.remove();
        },
    };
}

test('the first hover shows the card', () => {
    const { host, done } = hovered({ thing: '7', text: 'Ilse', labelKind: 'name' });
    try {
        const at = host.querySelector<HTMLElement>('.wb-hover-at');
        expect(at).not.toBeNull();
        expect(at?.matches(':popover-open')).toBe(true);
    } finally {
        done();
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
