/**
 * @typedef {object} PageMacroContext
 * @property {string} [persona] persona currently selected for the page's chat
 */

/**
 * Page macro context from `body.page_macro_context`, else the `x-st-page-macro-context` header.
 * @param {{ body?: any, headers?: Record<string, unknown> }} request
 * @returns {unknown}
 */
export function pageContextOf(request) {
    if (request.body?.page_macro_context && typeof request.body.page_macro_context === 'object') return request.body.page_macro_context;
    const header = request.headers?.['x-st-page-macro-context'];
    if (typeof header !== 'string' || header === '') return undefined;
    try {
        return JSON.parse(decodeURIComponent(header));
    } catch {
        return undefined;
    }
}

/**
 * @param {unknown} body
 * @returns {PageMacroContext}
 */
export function readPageMacroContext(body) {
    if (!body || typeof body !== 'object') return {};
    const { persona } = /** @type {Record<string, any>} */ (body);
    return typeof persona === 'string' && persona !== '' ? { persona } : {};
}
