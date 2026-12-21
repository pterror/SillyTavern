import { createComponent } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { drawChild } from './view.ts';
import type { View } from './view.ts';

// For the composition root (packages/ui) and tests: mounting app views, and the kit's text and syntax contexts.
export { KitProvider } from './text.tsx';
export type { AvatarDrawer, Kit, KitCommand, UserTextEditing, UserTextEditorDrawn, UserTextReader } from './text.tsx';
export type { TextMark } from './api.ts';
export { SyntaxProvider } from './syntax.ts';
export { anchorOf } from './popover.tsx';
export type { Syntaxes, SyntaxSupport } from './syntax.ts';

/** A View as Solid draws it, to mount under old code or `render`. */
export const toElement = (view: View): JSX.Element => drawChild(view);

/**
 * An app component's View, made as the kit's JSX makes it (untracked, with its own owner), for old code that places it.
 * `toElement(viewOf(ChatTarget, { home }))`.
 */
export const viewOf = <P extends object>(app: (props: P) => View, props: P): View =>
    createComponent(app as unknown as (props: P) => JSX.Element, props) as unknown as View;
