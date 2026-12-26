import { createEffect, createRoot } from 'solid-js';
import type { Client } from '@st/page/client';
import { CARD_STYLES_VIEW } from '@st/chats/protocol';
import type { CardStylesView } from '@st/chats/protocol';

/** Keeps a stylesheet of `document` at the card styles that apply in the tab of `client`. Returns what ends it. */
export function mountCardStyles(document: Document, client: () => Client): () => void {
    const style = document.createElement('style');
    document.head.append(style);
    return createRoot((dispose) => {
        createEffect(
            () => client().view<CardStylesView>(CARD_STYLES_VIEW)()?.css ?? '',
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
