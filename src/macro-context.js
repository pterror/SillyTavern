/**
 * @typedef {object} PageMacroContext
 * @property {string} [input]
 * @property {number|null} [firstDisplayedMessageId]
 * @property {boolean} [isMobile]
 * @property {number} [utcOffset]
 * @property {string} [lastGenerationType]
 * @property {string} [persona] the persona the page's chat is with now
 */

/**
 * What the page knows that macros read, as a request says it: in its body, or in the header every request carries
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
    const sentContext = /** @type {Record<string, any>} */ (body);
    return {
        ...(typeof sentContext.input === 'string' ? { input: sentContext.input } : {}),
        ...(typeof sentContext.firstDisplayedMessageId === 'number' ? { firstDisplayedMessageId: sentContext.firstDisplayedMessageId } : {}),
        ...(typeof sentContext.isMobile === 'boolean' ? { isMobile: sentContext.isMobile } : {}),
        ...(typeof sentContext.lastGenerationType === 'string' ? { lastGenerationType: sentContext.lastGenerationType } : {}),
        ...(typeof sentContext.persona === 'string' && sentContext.persona !== '' ? { persona: sentContext.persona } : {}),
        ...(Number.isFinite(sentContext.utcOffset) && Math.abs(sentContext.utcOffset) <= 16 * 60 ? { utcOffset: sentContext.utcOffset } : {}),
    };
}

/**
 * @param {object} params
 * @param {Record<string, any>} params.powerUser
 * @param {string} params.mainApi
 * @param {string} [params.type]
 * @param {string} [params.lastGenerationType]
 * @param {number} params.maxContext
 * @param {number} params.maxResponse
 * @param {PageMacroContext} [params.pageContext]
 * @returns {import('./macro-substitution.js').SubstituteParamsContext}
 */
export function generationMacroContext({ powerUser, mainApi, type, lastGenerationType, maxContext, maxResponse, pageContext = {} }) {
    return {
        mainApi,
        maxContextTokens: maxContext,
        maxResponseTokens: maxResponse,
        maxPromptTokens: maxContext - maxResponse,
        lastGenerationType: lastGenerationType ?? (type || 'normal'),
        instruct: powerUser.instruct,
        sysprompt: powerUser.sysprompt,
        contextTemplate: powerUser.context,
        preferCharacterPrompt: !!powerUser.prefer_character_prompt,
        currentInput: pageContext.input,
        firstDisplayedMessageId: pageContext.firstDisplayedMessageId,
        isMobile: pageContext.isMobile,
        utcOffset: pageContext.utcOffset,
    };
}

/**
 * @param {{ max_context?: number, amount_gen?: number, oai_settings?: Record<string, any> }} settings
 * @param {string} mainApi
 * @returns {{ maxContext: number, maxResponse: number }}
 */
export function apiTokenLimits({ max_context, amount_gen, oai_settings }, mainApi) {
    return mainApi === 'openai'
        ? { maxContext: oai_settings?.openai_max_context ?? 4095, maxResponse: oai_settings?.openai_max_tokens ?? 300 }
        : { maxContext: max_context ?? 8192, maxResponse: amount_gen ?? 0 };
}
