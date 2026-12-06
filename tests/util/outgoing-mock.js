import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mock } from 'bun:test';

/** The module every outgoing request of the server goes through */
export const OUTGOING_FETCH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'outgoing-fetch.js');

/**
 * @typedef {import('../../src/outgoing-fetch.js').fetchOutgoing} FetchOutgoing
 */

/**
 * Answers the server's outgoing requests with `handler` from now on, given each request and the function that answered
 * them until now. Modules that already imported `fetchOutgoing` see the change.
 * @param {(input: string | URL, init: Parameters<FetchOutgoing>[1], next: FetchOutgoing) => Promise<Response>} handler
 * @returns {Promise<() => void>} puts back the function that answered them before
 */
export async function mockOutgoing(handler) {
    // A copy: mock.module rebinds the module's own exports to the mock's.
    const before = { ...await import(OUTGOING_FETCH) };
    mock.module(OUTGOING_FETCH, () => ({ ...before, fetchOutgoing: (input, init) => handler(input, init, before.fetchOutgoing) }));
    return () => mock.module(OUTGOING_FETCH, () => before);
}
