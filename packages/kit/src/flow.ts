import { For as SolidFor, Show as SolidShow } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { Child, View } from './view.ts';

// Solid's own control flow, typed for app code: the same functions, which draw nothing themselves. The kit draws what
// they return through drawChild.

export const Show = SolidShow as unknown as <T>(props: {
    when: T | undefined | null | false;
    fallback?: Child;
    children: Child | ((item: Accessor<NonNullable<T>>) => Child);
}) => View;

export const For = SolidFor as unknown as <T>(props: {
    each: readonly T[] | undefined | null | false;
    fallback?: Child;
    children: (item: T, index: Accessor<number>) => Child;
}) => View;
