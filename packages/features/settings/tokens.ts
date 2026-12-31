import { createEffect, createRoot, createSignal } from 'solid-js';
import { lightnessOf } from '@st/kit/color';
import { SURFACE, TEXT_COLOR, propertyOf } from '@st/kit/tokens';
import { appliedView } from './applied.ts';
import { SETTINGS, tokenOf } from './protocol.ts';
import type { AppliedView } from './protocol.ts';
import type { Client } from '@st/page/client';

// An element, as far as applyTokens uses it (this package's program has no DOM).
type Styled = {
    readonly style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown };
};

/** The computed value on the target of a custom property, as `getComputedStyle` gives it. */
type Computed = (property: string) => string;

/**
 * The theme's `color-scheme`: dark where its surface is darker than its text; null where either is in a form
 * `lightnessOf` doesn't read. What shows through a translucent surface isn't known, so it counts as what the text is
 * readable on: black behind light text, white behind dark. `only`: the browser must not recolor the page.
 */
function schemeOf(computed: Computed): 'only dark' | 'only light' | null {
    const surface = lightnessOf(computed(propertyOf(SURFACE)));
    const text = lightnessOf(computed(propertyOf(TEXT_COLOR)));
    if (surface === null || text === null) return null;
    const { l, alpha } = surface;
    const behind = text.l > 0.5 ? 0 : 1;
    return l * alpha + behind * (1 - alpha) < text.l ? 'only dark' : 'only light';
}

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
 * tab, as APPLIED_VIEW changes; a property no longer set is removed, so the style sheets' value shows again. Until the
 * view is read, nothing is set. A property being previewed shows its preview over the view until the preview ends.
 * With them it sets `color-scheme` (`schemeOf`), read from what the kit's tokens then compute to on `target`; the kit's
 * stylesheet, which registers them as colors, must be in the document.
 */
export function applyTokens(client: Client, home: Client, target: Styled, computed: Computed): AppliedTokens {
    const view = appliedView(client, home);
    // The view is a store reconciled in place: reading each value tracks it.
    const tokensOf = (now: AppliedView) => {
        const tokens: Record<string, string> = {};
        for (const [name, value] of Object.entries(now)) {
            const token = tokenOf(SETTINGS[name]!, value);
            if (token !== null) tokens[token.property] = token.value;
        }
        return tokens;
    };
    const [previews, setPreviews] = createSignal<Readonly<Record<string, string>>>({});
    const stop = createRoot((dispose) => {
        let set: readonly string[] = [];
        const copied = () => {
            const now = view();
            return now === undefined ? undefined : { ...tokensOf(now), ...previews() };
        };
        createEffect(copied, (tokens) => {
            if (tokens === undefined) return;
            for (const property of set) if (!Object.hasOwn(tokens, property)) target.style.removeProperty(property);
            for (const [property, value] of Object.entries(tokens)) target.style.setProperty(property, value);
            set = Object.keys(tokens);
            const scheme = schemeOf(computed);
            if (scheme === null) target.style.removeProperty('color-scheme');
            else target.style.setProperty('color-scheme', scheme);
        });
        return dispose;
    });
    const preview: TokenPreview = (property, value) => {
        const { [property]: _, ...rest } = previews();
        setPreviews(value === null ? rest : { ...rest, [property]: value });
    };
    return { stop, preview, value: (property) => ({ ...tokensOf(view() ?? {}), ...previews() })[property] };
}
