// Preloaded into every `bun test` run (bun-test-root.js): the server's outgoing requests reach this machine only. A
// request anywhere else is refused unless a test answers it (`mockOutgoing`).
import { isLoopbackHost } from '../e2e-loopback-only.js';
import { OUTGOING_FETCH, mockOutgoing } from './outgoing-mock.js';

/** fetchOutgoing itself, for a test of what it does with a host it can't reach (with the resolver faked) */
export const { fetchOutgoing: unguardedFetchOutgoing } = await import(OUTGOING_FETCH);

await mockOutgoing(async (input, init, next) => {
    const url = new URL(input);
    if (!isLoopbackHost(url.hostname)) {
        throw Object.assign(new Error(`Tests reach this machine only, so ${url.origin} was refused`), { code: 'TEST_NOT_LOOPBACK' });
    }
    return next(input, init);
});
