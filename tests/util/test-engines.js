import { loadEngine } from '../../engine/load.js';

export const ENGINE_KINDS = /** @type {const} */ (['native']);

/** @returns {any} */
export function testEngine() {
    return loadEngine().binding;
}

/** @returns {Record<string, any>} by kind */
export function testEngines() {
    return Object.fromEntries(ENGINE_KINDS.map(kind => [kind, testEngine()]));
}
