import type { Reference } from './api.ts';

export type { Reference } from './api.ts';

const ID = Symbol('reference id');

type Inner = Reference & { readonly [ID]: string };

let made = 0;

/** A handle naming one kit part to another (a disclosure to its panel); the kit makes it an element id. */
export function reference(): Reference {
    made += 1;
    return Object.freeze({ [ID]: `kit-ref-${made}` }) as unknown as Inner;
}

/** The element id `handle` stands for; undefined for no handle. */
export const idOf = (handle: Reference | undefined): string | undefined =>
    handle === undefined ? undefined : (handle as Inner)[ID];
