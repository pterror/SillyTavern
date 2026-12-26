import { createEffect, createRoot } from 'solid-js';
import type { Client } from '@st/page/client';
import { CARD_STYLES_VIEW } from '@st/chats/protocol';
import type { CardStylesView } from '@st/chats/protocol';
import type { OldChats } from './chats.ts';
import type { TextShowing } from './appearance.ts';

/** Keeps a stylesheet of `document` at the card styles that apply in the tab of `client`. Returns what ends it. */
export function mountCardStyles(
    document: Document,
    client: () => Client,
    stylesIn: OldChats['cardStyles'],
    showing: (client: Client) => TextShowing,
): () => void {
    const style = document.createElement('style');
    document.head.append(style);
    return createRoot((dispose) => {
        createEffect(
            // Read here in full: a view changes in place.
            () => {
                const cards = client().view<CardStylesView>(CARD_STYLES_VIEW)()?.cards ?? [];
                const { mediaAllowed } = showing(client());
                return cards.map(({ avatar, notes }) => stylesIn(notes, mediaAllowed([avatar]))).join('\n');
            },
            (css) => {
                style.textContent = css;
            },
        );
        return () => {
            dispose();
            style.remove();
        };
    });
}
