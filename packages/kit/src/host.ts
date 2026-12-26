import { createComponent } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { component, drawChild } from './view.ts';
import type { View } from './view.ts';

// For the composition root (packages/ui) and tests: mounting app views, and the kit's text and syntax contexts.
export { KitProvider } from './text.tsx';
export type { Kit, KitCommand, UserTextEditing, UserTextEditorDrawn, UserTextReader } from './text.tsx';
export type { TextMark } from './api.ts';
export { SyntaxProvider } from './syntax.ts';
export { Notices } from './notices.tsx';
export type { NoticeProps } from './notices.tsx';
export { anchorOf } from './popover.tsx';
export { iconClass } from './icons.tsx';
// For old code drawing its own controls: where a press asks to open, as kit controls tell `onOpen`.
export { whereOf } from './where.ts';
export type { Syntaxes, SyntaxSupport } from './syntax.ts';

/** A View as Solid draws it, to mount under old code or `render`. */
export const toElement = (view: View): JSX.Element => drawChild(view);

/**
 * An app component's View, made as the kit's JSX makes it (untracked, with its own owner), for old code that places it.
 * `toElement(viewOf(ChatTarget, { home }))`.
 */
export const viewOf = <P extends object>(app: (props: P) => View, props: P): View =>
    createComponent(app as unknown as (props: P) => JSX.Element, props) as unknown as View;

/**
 * An element old code draws, as a View for a kit part's content (a tab panel's body); the element keeps its identity.
 * It is marked `data-host`, where the kit's rules for what is inside a component stop.
 */
export const slotOf = (element: HTMLElement): View => {
    element.setAttribute('data-host', '');
    return component(() => element)({});
};
