/**
 * Jest's `resetModules`, missing from bun:test: clears the module cache, so the next import of each module
 * re-evaluates it. Existing imports keep their instances; `mock.module` mocks stay. Like Jest, also calls `mockClear`
 * on global mock functions (e.g. a mocked `fetch`).
 */
export function resetModules() {
    for (const key of Object.keys(require.cache)) delete require.cache[key];
    for (const key of Object.getOwnPropertyNames(globalThis)) {
        const value = Object.getOwnPropertyDescriptor(globalThis, key)?.value;
        if (typeof value === 'function' && typeof value.mockClear === 'function' && value.mock) value.mockClear();
    }
}
