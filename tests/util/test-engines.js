import { loadEngine } from '../../engine/load.js';

/** @returns {any} */
export function testEngine() {
    return loadEngine().binding;
}
