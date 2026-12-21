import { createEffect, createRoot } from 'solid-js';
import { TOKENS_VIEW } from './protocol.ts';
import type { TokensView } from './protocol.ts';
import type { Client } from '@st/page/client';

// An element, as far as applyTokens uses it (this package's program has no DOM).
type Styled = {
    readonly style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown };
};

/**
 * Sets on `target` (the document's root element) each custom property the token settings resolve to for `client`'s
 * tab, as TOKENS_VIEW changes; a property no longer in it is removed, so the style sheets' value shows again. Until the
 * view is read, nothing is set. Returns a function that stops it.
 */
export function applyTokens(client: Client, target: Styled): () => void {
    const view = client.view<TokensView>(TOKENS_VIEW);
    return createRoot((dispose) => {
        let set: readonly string[] = [];
        // The view is a store reconciled in place: copying it tracks each property.
        const copied = () => {
            const now = view();
            return now === undefined ? undefined : { ...now };
        };
        createEffect(copied, (tokens) => {
            if (tokens === undefined) return;
            for (const property of set) if (!Object.hasOwn(tokens, property)) target.style.removeProperty(property);
            for (const [property, value] of Object.entries(tokens)) target.style.setProperty(property, value);
            set = Object.keys(tokens);
        });
        return dispose;
    });
}
