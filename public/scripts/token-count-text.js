/**
 * @param {unknown} extra
 * @param {unknown} mes
 * @returns {string}
 */
export function tokenCountText(extra, mes) {
    const reasoning = extra && typeof extra === 'object' ? /** @type {Record<string, unknown>} */ (extra).reasoning : undefined;
    return (typeof reasoning === 'string' ? reasoning : '') + (typeof mes === 'string' ? mes : '');
}
