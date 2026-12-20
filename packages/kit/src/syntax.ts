import { createContext, useContext } from 'solid-js';
import type { RichTextField } from '@pterror/interact-solid/2/rich-text-field';
import type { Text } from '@st/protocol/text';

export type Syntax = 'plain' | 'prompt' | 'json' | 'css' | 'yaml' | 'grammar' | 'tokens';

type FieldProps = Parameters<typeof RichTextField>[0];

/** What the composition root gives for a syntax: interact's rich text field's rules, words and parse, and a check. */
export type SyntaxSupport = {
    readonly rules?: FieldProps['rules'];
    readonly words?: FieldProps['words'];
    readonly implementations?: FieldProps['implementations'];
    readonly validate?: ((typed: string) => Text | null) | undefined;
};

/** One entry per syntax but plain: the type keeps the wiring exhaustive. */
export type Syntaxes = { readonly [S in Exclude<Syntax, 'plain'>]: SyntaxSupport };

const SyntaxContext = createContext<Syntaxes | null>(null);

export const SyntaxProvider = SyntaxContext;

/** The root's support for each syntax: none for `plain`, or outside a SyntaxProvider (tests). */
export function useSyntaxes(): (syntax: Syntax) => SyntaxSupport | undefined {
    const syntaxes = useContext(SyntaxContext);
    return (syntax) => (syntax === 'plain' || syntaxes === null ? undefined : syntaxes[syntax]);
}
