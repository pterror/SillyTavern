import { createEffect, createRoot, createSignal } from 'solid-js';
import { TOKENS_VIEW } from './protocol.ts';
import type { TokensView } from './protocol.ts';
import type { Client } from '@st/page/client';

// An element, as far as applyTokens uses it (this package's program has no DOM).
type Styled = {
    readonly style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown };
};

/** Shows `value` as custom property `property` before it is saved; null ends that, showing the resolved value again. */
export type TokenPreview = (property: `--${string}`, value: string | null) => void;

/** `value`: what custom property `property` is set to now (its preview, else the view's); undefined: unset. */
export type AppliedTokens = {
    readonly stop: () => void;
    readonly preview: TokenPreview;
    readonly value: (property: `--${string}`) => string | undefined;
};

/**
 * Sets on `target` (the document's root element) each custom property the token settings resolve to for `client`'s
 * tab, as TOKENS_VIEW changes; a property no longer in it is removed, so the style sheets' value shows again. Until the
 * view is read, nothing is set. A property being previewed shows its preview over the view until the preview ends.
 */
export function applyTokens(client: Client, target: Styled): AppliedTokens {
    const view = client.view<TokensView>(TOKENS_VIEW);
    const [previews, setPreviews] = createSignal<Readonly<Record<string, string>>>({});
    const stop = createRoot((dispose) => {
        let set: readonly string[] = [];
        // The view is a store reconciled in place: copying it tracks each property.
        const copied = () => {
            const now = view();
            return now === undefined ? undefined : { ...now, ...previews() };
        };
        createEffect(copied, (tokens) => {
            if (tokens === undefined) return;
            for (const property of set) if (!Object.hasOwn(tokens, property)) target.style.removeProperty(property);
            for (const [property, value] of Object.entries(tokens)) target.style.setProperty(property, value);
            set = Object.keys(tokens);
        });
        return dispose;
    });
    const preview: TokenPreview = (property, value) => {
        const { [property]: _, ...rest } = previews();
        setPreviews(value === null ? rest : { ...rest, [property]: value });
    };
    return { stop, preview, value: (property) => ({ ...view(), ...previews() })[property] };
}
