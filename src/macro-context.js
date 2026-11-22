import { appendUnderStart } from './pending-first-message.js';
import { baselineOf, metadataChanges } from '../public/scripts/state-sync.js';
import { recordStored } from './stored-messages.js';

/**
 * @typedef {object} PageMacroContext
 * @property {string} [chatId]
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
        ...(typeof sentContext.chatId === 'string' ? { chatId: sentContext.chatId } : {}),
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
 * @param {Record<string, any>} params.extensionSettings
 * @param {string} params.mainApi
 * @param {string} [params.type]
 * @param {string} [params.lastGenerationType]
 * @param {number} params.maxContext
 * @param {number} params.maxResponse
 * @param {PageMacroContext} [params.pageContext]
 * @returns {import('./macro-substitution.js').SubstituteParamsContext}
 */
export function generationMacroContext({ powerUser, extensionSettings, mainApi, type, lastGenerationType, maxContext, maxResponse, pageContext = {} }) {
    extensionSettings.variables ??= {};
    extensionSettings.variables.global ??= {};
    return {
        globalVariables: extensionSettings.variables.global,
        chatId: pageContext.chatId,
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

/**
 * @typedef {{ set: Record<string, unknown>, unset: string[] }} VariableChanges
 * @typedef {{ chat: Map<string, string>, global: Map<string, string> }} VariablesBefore
 */

/**
 * @param {Record<string, any>} chatMetadata
 * @param {Record<string, any>} globalVariables
 * @returns {VariablesBefore}
 */
export function variablesBefore(chatMetadata, globalVariables) {
    return { chat: baselineOf(chatMetadata), global: baselineOf({ variables: globalVariables }) };
}

/** @param {VariableChanges | undefined} changes */
const anyChange = changes => (changes && (Object.keys(changes.set).length || changes.unset.length) ? changes : null);

/**
 * @param {Record<string, any>} chatMetadata
 * @param {Record<string, any>} globalVariables
 * @param {VariablesBefore} before
 * @returns {{ chat: VariableChanges | null, global: VariableChanges | null }}
 */
export function macroVariableChanges(chatMetadata, globalVariables, before) {
    return {
        chat: anyChange(metadataChanges(chatMetadata, before.chat)?.variables),
        global: anyChange(metadataChanges({ variables: globalVariables }, before.global)?.variables),
    };
}

/**
 * @param {import('express').Response} response
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {string|null|undefined} at
 * @param {{ chat: VariableChanges | null, global: VariableChanges | null }} changes
 * @param {{ withReply?: boolean }} [options] withReply: a reply will be stored, and a waiting opening with it
 */
export async function storeMacroVariables(response, chat, at, { chat: chatVariables, global }, { withReply = true } = {}) {
    if (global) recordStored(response, { ref: 'macro-global-variables', node_id: '', global_variables: global });
    if (!chatVariables) return;
    if (!at && chat.pendingFirstMessage) {
        chat.pendingFirstMessage.variables = chatVariables;
        if (!withReply) await appendUnderStart(chat, { contents: [] });
        return;
    }
    at ||= chat.openedAt;
    const actor = chat.session.actor();
    const merged = await chat.store.chats.mergeMetadata({ tree: chat.tree, at: at || null, set: {}, unset: [], variables: chatVariables, actor });
    if (!merged.ok) {
        console.warn('The chat variables the prompt\'s macros changed could not be stored:', merged.reason);
        return;
    }
    recordStored(response, { ref: 'macro-variables', node_id: at || '', variables: chatVariables });
}
