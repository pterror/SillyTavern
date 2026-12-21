import { DEV, createComponent, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { isText } from '@st/protocol/text';
import { TextView } from './text.tsx';

import type { View } from './api.ts';

export type { Child, View } from './api.ts';

// Symbol.for, so a second copy of the kit still recognizes a View.
const VIEW = Symbol.for('st.view');

type Drawn = { readonly [VIEW]: JSX.Element };

const isDrawn = (value: unknown): value is Drawn => typeof value === 'object' && value !== null && VIEW in value;

/** A kit component, as app code sees it: drawn by Solid, handed out as a View. */
export function component<P>(draw: (props: P) => JSX.Element): (props: P) => View {
    return (props) => Object.freeze({ [VIEW]: draw(props) }) as unknown as View;
}

/**
 * What the kit draws for app content. Functions are the compiler's reactive holes (`memo`) and Solid's control flow,
 * and draw what they return. Anything else that isn't a View or a Text (a string, a number, a DOM node) is refused:
 * an error while developing and testing, left out and logged in production.
 */
export function drawChild(child: unknown): JSX.Element {
    if (child === null || child === undefined || child === false) return null;
    if (isDrawn(child)) return child[VIEW];
    if (isText(child)) return createComponent(TextView, { text: child });
    if (Array.isArray(child)) return child.map((each: unknown) => drawChild(each));
    // Each hole is its own memo: Solid draws an array of functions in one computation, and the compiled `memo` reads
    // through, so without one a hole would run again, drawing its components anew, whenever a sibling changed. Its
    // JSX.Element type leaves functions out.
    if (typeof child === 'function')
        return createMemo(() => drawChild((child as () => unknown)())) as unknown as JSX.Element;
    const message = `The kit draws only Views and Texts; got ${typeof child === 'object' ? 'an object' : typeof child}.`;
    if (DEV !== undefined) throw new TypeError(message);
    console.error(message, child);
    return null;
}
