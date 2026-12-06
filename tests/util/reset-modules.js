/**
 * Jest's `resetModules`, which bun:test lacks: every module loaded so far is evaluated afresh by its next import, so
 * module state starts over. Modules already imported keep the instances they hold; `mock.module` mocks stay in place.
 * As Jest's does, it clears the recorded calls of mock functions that are globals (a mocked `fetch`).
 */
export function resetModules() {
    for (const key of Object.keys(require.cache)) delete require.cache[key];
    for (const key of Object.getOwnPropertyNames(globalThis)) {
        const value = Object.getOwnPropertyDescriptor(globalThis, key)?.value;
        if (typeof value === 'function' && typeof value.mockClear === 'function' && value.mock) value.mockClear();
    }
}
