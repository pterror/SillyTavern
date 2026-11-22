import { getStringHash } from './hash-utils.js';

/**
 * @param {unknown} extra
 * @param {unknown} mes
 * @returns {string}
 */
export function tokenCountText(extra, mes) {
    const reasoning = extra && typeof extra === 'object' ? /** @type {Record<string, unknown>} */ (extra).reasoning : undefined;
    return (typeof reasoning === 'string' ? reasoning : '') + (typeof mes === 'string' ? mes : '');
}

/**
 * @param {unknown} extra
 * @param {unknown} mes
 * @returns {number}
 */
export function tokenCountTextHash(extra, mes) {
    return getStringHash(tokenCountText(extra, mes));
}
