import { schemaOf } from './setting-schemas.js';

export let amount_gen = schemaOf('amount_gen')?.default;

export let max_context = schemaOf('max_context')?.default;

/** @type {string} */
export let main_api;

/**
 * @param {number} value
 */
export function setAmountGen(value) {
    amount_gen = value;
}

/**
 * @param {number} value
 */
export function setMaxContext(value) {
    max_context = value;
}

/**
 * @param {string} value
 */
export function setMainApi(value) {
    main_api = value;
}
