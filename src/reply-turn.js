import { chatContext } from './chat-request.js';
import { unstoredReply } from './assistant-reply-persist.js';
import { generateTurnOf } from './page-writes.js';
import { startItemizing } from './prompt-itemization.js';
import { readReasoningFormat, readReplyFinishSettings } from './reply-reasoning.js';
import { storeUserMessage } from './stored-messages.js';

/**
 * One generation in a chat, as the request asks for it.
 * @typedef {object} ReplyTurn
 * @property {import('./chat-request.js').ChatContext} chat
 * @property {string} type
 * @property {boolean} isStored whether the reply goes into the chat
 * @property {Record<string, any> | null} userMessage
 * @property {import('./page-writes.js').QuietPrompt} quiet
 * @property {Record<string, any>} prompt what the backends' prompt builders take
 */

/**
 * @param {any} body
 * @returns {boolean} whether the generation is in a chat, not from a prompt in the body
 */
export const isChatTurn = body => Boolean(body?.owner_id && (body.character_avatar || body.group_id));

/**
 * Stores what the page wrote before asking and reads the request.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @returns {Promise<ReplyTurn | null>} null after an error response was sent
 */
export async function openReplyTurn(request, response) {
    const { character_avatar: characterAvatar, group_id: groupId, type = 'normal' } = request.body;
    const chat = await chatContext(request, { avatar: characterAvatar, group: groupId });
    if (!chat) {
        response.status(400).send({ error: true, message: groupId ? `Group not found: ${groupId}` : `Character not found: ${characterAvatar}` });
        return null;
    }
    const sent = await generateTurnOf(response, chat, request.body);
    if (!sent) return null;
    const { nodeId, userMessageText, userMessageExtra, userMessage, quiet, responseLength, skipWorldInfoAndNote, forceName2 } = sent;
    const isImpersonate = type === 'impersonate';
    return {
        chat, type, isStored: !isImpersonate && type !== 'quiet', userMessage, quiet,
        prompt: {
            request, characterAvatar, groupId, chat, nodeId,
            type, isImpersonate, isContinue: type === 'continue', isSwipe: type === 'swipe' || type === 'regenerate',
            userMessageText, userMessageExtra, userMessagePersona: userMessage?.persona ?? null, responseLength, skipWorldInfoAndNote, forceName2,
        },
    };
}

/**
 * The message the prompt ends at, which the reply is stored under (or in place of).
 * @param {{ resolvedNodeId?: string | null, chatResolutionAmbiguous?: boolean }} input
 * @param {{ nodeId?: string | null, isContinue: boolean, isSwipe: boolean, messages: number }} turn `messages`: how many the chat has
 * @returns {string | null}
 */
export function anchorOf(input, { nodeId, isContinue, isSwipe, messages }) {
    if (nodeId === undefined) throw new Error('node_id is required (pass null explicitly for a brand-new, empty conversation)');
    if (nodeId === null && input.chatResolutionAmbiguous) {
        throw new Error('node_id is required: this chat is not at its start - pass the node_id of the message to generate from (null is only valid in a new chat)');
    }
    if (nodeId !== null && input.resolvedNodeId == null) throw new Error(`Chat node not found: ${nodeId}`);
    if ((isContinue || isSwipe) && messages === 0) throw new Error('Cannot continue/swipe an empty chat.');
    return nodeId ?? input.resolvedNodeId ?? null;
}

/**
 * Stores the user's message and makes the pending reply that streams and answers are given.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {ReplyTurn} turn
 * @param {{ anchorNodeId: string | null, anchorContent: any, activations: any, name1: string, name2: string, itemize: () => Promise<any>, countText: (text: string) => Promise<number> }} built
 * @param {{ mainApi: string, source?: string | null, model?: string | null | Promise<string | null> }} generatedBy
 * @param {object[]} warnings
 * @returns {Promise<Record<string, any> | null>} null after an error response was sent
 */
export async function pendingReplyOf(request, response, turn, built, generatedBy, warnings) {
    const { directories } = request.user;
    const { chat, prompt, userMessage } = turn;
    const of = { avatar: prompt.characterAvatar, groupId: prompt.groupId };
    if (!turn.isStored) return unstoredReply(await readReasoningFormat(directories, of));

    let sentNodeId = null;
    if (typeof prompt.userMessageText === 'string') {
        sentNodeId = await storeUserMessage(response, { chat, anchorNodeId: built.anchorNodeId, ref: request.body.user_message_ref, message: /** @type {object} */ (userMessage) });
        if (!sentNodeId) return null;
    }
    // Makes the tab's session before the backend is asked, so that it exists however the reply ends.
    chat.session.actor();
    const anchorNodeId = sentNodeId ?? built.anchorNodeId;
    const { round = null } = response.locals;
    round?.began({ after: anchorNodeId, before: prompt.isContinue ? String(built.anchorContent?.mes ?? '') : '' });
    return {
        chat, directories, anchorNodeId, name2: built.name2, speaker: prompt.characterAvatar ?? null, round,
        isSwipe: prompt.isSwipe, isContinue: prompt.isContinue, anchorContent: prompt.isContinue && sentNodeId !== null ? userMessage : built.anchorContent,
        activations: built.activations, sentNodeId, warnings,
        generationStop: response.locals.generationStop,
        itemization: startItemizing(built.itemize),
        countText: built.countText,
        finish: await readReplyFinishSettings(directories, { ...generatedBy, ...of, name1: built.name1, name2: built.name2 }),
    };
}
