// Preloaded into every `bun test` run (bun-test-root.js): refuses the server's outgoing requests to non-loopback hosts
// unless a test mocks them (`mockOutgoing`).
import { isLoopbackHost } from '../e2e-loopback-only.js';
import { OUTGOING_FETCH, mockOutgoing } from './outgoing-mock.js';

/** The unguarded fetchOutgoing, for tests of its handling of unreachable hosts (with a faked resolver) */
export const { fetchOutgoing: unguardedFetchOutgoing } = await import(OUTGOING_FETCH);

await mockOutgoing(async (input, init, next) => {
    const url = new URL(input);
    if (!isLoopbackHost(url.hostname)) {
        throw Object.assign(new Error(`Refused outgoing request to ${url.origin}: tests allow loopback hosts only`), { code: 'TEST_NOT_LOOPBACK' });
    }
    return next(input, init);
});
