import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mock } from 'bun:test';

/** Path of src/outgoing-fetch.js, which all of the server's outgoing requests go through */
export const OUTGOING_FETCH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'outgoing-fetch.js');

/**
 * @typedef {import('../../src/outgoing-fetch.js').fetchOutgoing} FetchOutgoing
 */

/**
 * Replaces `fetchOutgoing` with `handler`, which receives each request and the previous `fetchOutgoing` as `next`.
 * Modules that already imported `fetchOutgoing` see the replacement.
 * @param {(input: string | URL, init: Parameters<FetchOutgoing>[1], next: FetchOutgoing) => Promise<Response>} handler
 * @returns {Promise<() => void>} restores the previous `fetchOutgoing`
 */
export async function mockOutgoing(handler) {
    // Copy: mock.module rebinds the module's own exports to the mock's.
    const before = { ...await import(OUTGOING_FETCH) };
    mock.module(OUTGOING_FETCH, () => ({ ...before, fetchOutgoing: (input, init) => handler(input, init, before.fetchOutgoing) }));
    return () => mock.module(OUTGOING_FETCH, () => before);
}
