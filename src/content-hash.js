import { createHash } from 'node:crypto';

/**
 * @param {unknown} value
 * @returns {unknown} `value` with every object's keys sorted, so equal JSON values serialize alike
 */
function sorted(value) {
    if (Array.isArray(value)) return value.map(sorted);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(/** @type {Record<string, unknown>} */ (value)[key])]));
}

/**
 * SHA-256 (hex) of a JSON value, the same for values that differ only in key order.
 * @param {unknown} value
 */
export function contentHash(value) {
    return createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
}
