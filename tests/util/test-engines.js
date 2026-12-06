import { loadEngine } from '../../engine/load.js';

// FIXME: the wasm engine returns here with the C API wasm build. The current wasm build needs WASI's initialize(),
// which Bun's node:wasi lacks, so until then the tests run the native engine only.
export const ENGINE_KINDS = /** @type {const} */ (['native']);

export const TESTS_WASM = /** @type {readonly string[]} */ (ENGINE_KINDS).includes('wasm');

/**
 * @param {'native'|'wasm'} kind
 * @returns {any}
 */
export function testEngine(kind) {
    return loadEngine(kind === 'wasm' ? { platform: null } : {}).binding;
}

/** @returns {Record<string, any>} by kind */
export function testEngines() {
    return Object.fromEntries(ENGINE_KINDS.map(kind => [kind, testEngine(kind)]));
}
