declare const VOICE: unique symbol;

/**
 * Whose user text it is, as the composition root's reader and editor draw it (the speaker, its macro values): a JSON
 * value only the root reads. The kit and app code pass it on as it is.
 */
export type Voice = { readonly [VOICE]: true };

/** Marks `value` as a voice: done where a feature's protocol defines its voices, never by page code. */
export const voice = (value: object): Voice => value as Voice;
