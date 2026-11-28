import { appendUnderStart } from './pending-first-message.js';
import { storedForm } from './chat-engine.js';
import { sanitizeUserMessageExtra } from './user-message-extra.js';
import { authorshipRecordOf } from './message-authorship.js';

/** @typedef {{ ref: string, node_id: string, authorship?: import('./message-authorship.js').StoredAuthorship, integrity?: string | null, metadata_not_saved?: true, state?: Record<string, unknown>, variables?: { set: Record<string, unknown>, unset: string[] }, global_variables?: { set: Record<string, unknown>, unset: string[] } }} StoredMessage */


/**
 * @param {any} body
 * @returns {{ text: string, extra: object, content: Record<string, any> } | null}
 */
export function sentUserMessageOf(body) {
    const message = body?.user_message;
    if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.mes !== 'string') return null;
    const content = { ...message };
    delete content.node_id;
    return { text: message.mes, extra: sanitizeUserMessageExtra(message.extra), content };
}

/**
 * @param {import('express').Response} response
 * @param {StoredMessage} stored
 */
export function recordStored(response, stored) {
    if (typeof stored.ref !== 'string' || stored.ref === '') return;
    response.locals.storedMessages ??= [];
    response.locals.storedMessages.push(stored);
    reportStoredOnErrorResponses(response);
    if (isStoredMessage(stored)) countStoredSoon(response);
}

const NOT_MESSAGE_KEYS = ['integrity', 'variables', 'global_variables', 'first_message_state', 'metadata_not_saved'];

/**
 * @param {Record<string, unknown>} stored
 */
export function isStoredMessage(stored) {
    return typeof stored.node_id === 'string' && stored.node_id !== '' && !NOT_MESSAGE_KEYS.some(key => key in stored);
}

/**
 * A count can be pushed before the answer names its node: the page holds it until then.
 * @param {import('express').Response} response
 */
function countStoredSoon(response) {
    const request = response.req;
    if (!request || typeof response.once !== 'function') return;
    if (!response.locals.countStored) {
        const body = request.body ?? {};
        const owner = { avatar: body.character_avatar || body.avatar_url, group: body.group_id };
        /** @type {Set<string>} */
        const counted = new Set();
        let soon = false;
        response.locals.countStored = () => {
            if (soon) return;
            soon = true;
            setImmediate(() => {
                soon = false;
                const nodeIds = (storedMessagesOf(response) ?? []).filter(isStoredMessage).map(s => s.node_id).filter(id => !counted.has(id));
                nodeIds.forEach(id => counted.add(id));
                if (!nodeIds.length) return;
                import('./message-count-service.js')
                    .then(service => service.pushStoredCounts(request, owner, nodeIds))
                    .catch(error => console.error('Could not count the stored messages:', error));
            });
        };
    }
    response.locals.countStored();
}

/**
 * @param {import('express').Response} response
 * @param {object} params
 * @param {import('./chat-request.js').ChatContext} params.chat
 * @param {string | null} params.anchorNodeId
 * @param {object} params.message
 * @param {unknown} params.ref
 * @returns {Promise<string|null>}
 */
export async function storeUserMessage(response, { chat, anchorNodeId, message, ref }) {
    const { store, tree, treeSpeaker, session } = chat;
    const contents = [storedForm(/** @type {Record<string, any>} */ (message))];
    const sendKeys = [typeof ref === 'string' ? ref : null];
    const writer = (await chat.writer?.()) ?? null;
    const appendResult = anchorNodeId === null
        ? await appendUnderStart(chat, { contents, sendKeys, writer })
        : await store.chats.appendMessages({ tree, treeSpeaker, after: anchorNodeId, contents, sendKeys, actor: session.actor(), draftSent: chat.draftSent ?? null, writer });
    const nodeId = appendResult.ok ? appendResult.node_ids?.[appendResult.node_ids.length - 1] ?? null : null;
    if (!nodeId) {
        const reason = appendResult.reason ?? 'no node was stored';
        console.error('Could not store the user\'s message:', reason);
        response.status(500).send({ error: { message: `Your message couldn't be saved (${reason}), so nothing was generated.` }, user_message_not_saved: true });
        return null;
    }
    if (typeof ref === 'string') recordStored(response, { ref, node_id: nodeId, ...await authorshipRecordOf(chat, nodeId) });
    return nodeId;
}

export const STORED_HEADER = 'X-ST-Stored';

/**
 * @param {import('express').Response} response
 */
function reportStoredOnErrorResponses(response) {
    if (response.locals.reportsStoredOnErrors) return;
    response.locals.reportsStoredOnErrors = true;

    const setStoredHeader = () => {
        const stored = storedMessagesOf(response);
        if (stored && !response.headersSent) {
            response.setHeader(STORED_HEADER, JSON.stringify(stored).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
        }
    };
    const withStoredError = (body) => {
        const isObject = body !== null && typeof body === 'object' && !Array.isArray(body) && !Buffer.isBuffer(body);
        if ((isObject && body.error) || response.statusCode >= 400) {
            setStoredHeader();
            if (isObject) body.stored ??= storedMessagesOf(response);
        }
        return body;
    };

    const writeHead = response.writeHead;
    response.writeHead = function (statusCode, ...rest) {
        if (statusCode >= 400) setStoredHeader();
        return writeHead.call(this, statusCode, ...rest);
    };
    const json = response.json;
    response.json = function (body) {
        return json.call(this, withStoredError(body));
    };
    const send = response.send;
    response.send = function (body) {
        return send.call(this, withStoredError(body));
    };
}

/**
 * @param {import('express').Response} response
 * @returns {StoredMessage[]|null}
 */
export function storedMessagesOf(response) {
    const stored = response.locals?.storedMessages;
    return Array.isArray(stored) && stored.length ? stored : null;
}

/**
 * @template T
 * @param {T} body
 * @param {import('express').Response} response
 * @returns {T}
 */
export function withStoredMessages(body, response) {
    const stored = storedMessagesOf(response);
    if (response.locals?.promptSummary && body !== null && typeof body === 'object') {
        /** @type {any} */ (body).prompt_summary = response.locals.promptSummary;
    }
    if (stored && body !== null && typeof body === 'object') {
        /** @type {any} */ (body).stored = stored;
    }
    return body;
}
