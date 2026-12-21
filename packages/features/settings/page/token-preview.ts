import { createContext, useContext } from 'solid-js';
import type { TokenPreview } from '../tokens.ts';

const TokenPreviewContext = createContext<TokenPreview | null>(null);

/** The root's preview of token settings (`applyTokens`); without one (tests), a preview shows nothing. */
export const TokenPreviewProvider = TokenPreviewContext;

export function useTokenPreview(): TokenPreview {
    const preview = useContext(TokenPreviewContext);
    return (property, value) => preview?.(property, value);
}
