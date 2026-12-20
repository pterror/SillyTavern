import type { JSX } from '@solidjs/web';
import { drawChild } from './view.ts';
import type { View } from './view.ts';

// For the composition root (packages/ui) and tests: mounting app views, and the kit's text and syntax contexts.
export { KitProvider } from './text.tsx';
export type { Kit, KitCommand } from './text.tsx';
export { SyntaxProvider } from './syntax.ts';
export type { Syntaxes, SyntaxSupport } from './syntax.ts';

/** A View as Solid draws it, to mount under old code or `render`. */
export const toElement = (view: View): JSX.Element => drawChild(view);
