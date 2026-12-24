export function start() {
    throw new Error('The new page is not available in unit tests');
}

/** A test that connects sets `globalThis.fakeConnection`. */
export const openConnection = (/** @type {any} */ options) => globalThis.fakeConnection(options);

export const SERVER_OWNED = new Set();

export { TRIGGER_MARK_CLASS, TRIGGER_MARK_EARLIER_CLASS } from '../../packages/protocol/src/name-styles.ts';
