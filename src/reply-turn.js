import { chatContext, pointOfReply } from './chat-request.js';
import { unstoredReply } from './assistant-reply-persist.js';
import { storedForm } from './chat-engine.js';
import { timedEffectChanges, timedEffectsAt } from './chat-timed-effects.js';
import { authoredContent } from './message-authorship.js';
import { NoSuchSpeaker, userMessage } from './messages-as.js';
import { greetingShown } from './pending-first-message.js';
import { startItemizing } from './prompt-itemization.js';
import { readReasoningFormat, readReplyFinishSettings } from './reply-reasoning.js';
import { idIn, settingsContextOf } from './settings-reads.js';
import { recordStored, storeUserMessage } from './stored-messages.js';

/**
 * What a page asks a generation for. It goes at the message `node_id` of `history`; null is the history's start, where
 * `greeting` names the one shown.
 * @typedef {object} ReplyAsked
 * @property {string} history
 * @property {string | null} node_id
 * @property {{ speaker: string, id: number }} [greeting]
 * @property {string} [type] `normal`, `regenerate`, `swipe`, `continue`, `impersonate`, `quiet` or `tool_result`
 * @property {string} [speaker] the character who replies; default: chosen by the chat's rules
 * @property {{ text: string, extra?: object, speaker?: string }} [message] the user's, stored before the reply; `speaker`:
 *   whom they play in it, default the tab's
 * @property {string} [message_ref] names the stored message in the answer
 */

/** @typedef {{ quietPrompt?: string, quietToLoud?: boolean, quietName?: string, quietImage?: string }} QuietPrompt */

/**
 * What the backends' prompt builders take of a generation.
 * @typedef {object} PromptAsked
 * @property {import('express').Request} request
 * @property {import('./chat-request.js').ChatContext} chat
 * @property {bigint | null} speaker
 * @property {string | null | undefined} nodeId
 * @property {import('./held.js').Point} point what holds there applies to the reply
 * @property {import('./settings-reads.js').SettingsContext} settingsContext
 * @property {string} type
 * @property {boolean} isSwipe the reply takes the place of the message `nodeId`
 * @property {boolean} isImpersonate
 * @property {boolean} isContinue
 * @property {Record<string, any> | null} userMessage
 * @property {number | undefined} responseLength
 * @property {boolean} skipWorldInfoAndNote
 * @property {boolean} forceName2
 */

/**
 * One generation in a chat, as the request asks for it.
 * @typedef {object} ReplyTurn
 * @property {import('./chat-request.js').ChatContext} chat
 * @property {boolean} isStored whether the reply goes into the chat
 * @property {Record<string, any> | null} userMessage
 * @property {QuietPrompt} quiet
 * @property {PromptAsked} prompt
 */

/**
 * @param {any} body
 * @returns {boolean} whether the generation is in a chat, not from a prompt in the body
 */
export const isChatTurn = body => typeof body?.history === 'string' && body.history !== '';

const textOf = (/** @type {unknown} */ value) => (typeof value === 'string' && value !== '' ? value : undefined);

/**
 * @param {any} body
 * @returns {QuietPrompt}
 */
const quietOf = body => ({
    quietPrompt: textOf(body.quiet_prompt),
    quietToLoud: body.quiet_to_loud === true ? true : undefined,
    quietName: textOf(body.quiet_name),
    quietImage: textOf(body.quiet_image),
});

/**
 * @param {QuietPrompt} quiet
 * @returns {Record<string, any>}
 */
export function textCompletionQuietInput(quiet) {
    if (!quiet.quietPrompt) return {};
    return { quiet_prompt: quiet.quietPrompt, quietToLoud: quiet.quietToLoud ?? false, quietName: quiet.quietName };
}

/**
 * Reads what the request asks a prompt for, and gives `chat` the greeting it goes under.
 * @param {import('express').Request} request
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {{ message?: Record<string, any> | null, record?: (stored: import('./stored-messages.js').StoredMessage) => void }} [o]
 *   `record`: told of the greeting once it is stored
 * @returns {Promise<PromptAsked>}
 */
export async function promptAsked(request, chat, { message = null, record = () => {} } = {}) {
    const { body } = request;
    const nodeId = body.node_id === undefined ? undefined : textOf(body.node_id) ?? null;
    const greeting = nodeId === null ? await greetingShown(chat, body.greeting) : null;
    if (greeting) chat.pendingFirstMessage = { messages: [greeting], record };
    const type = textOf(body.type) ?? 'normal';
    const isSwipe = type === 'swipe' || type === 'regenerate';
    const speaker = idIn(body.speaker);
    const point = await pointOfReply(chat, { nodeId, replacesLast: isSwipe });
    const length = body.response_length;
    return {
        request, chat, speaker, nodeId, point, type, isSwipe, isImpersonate: type === 'impersonate', isContinue: type === 'continue',
        userMessage: message,
        settingsContext: await settingsContextOf(chat.directories, { character: speaker, point, tab: chat.tab }),
        responseLength: Number.isInteger(length) && length > 0 ? length : undefined,
        skipWorldInfoAndNote: body.skip_wian === true, forceName2: body.force_name2 === true,
    };
}

/**
 * What the user says first, as it would be stored.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {any} body `ReplyAsked`
 * @returns {Promise<Record<string, any> | null>}
 * @throws {NoSuchSpeaker}
 */
export async function messageAsked(chat, { message }) {
    if (typeof message?.text !== 'string') return null;
    return authoredContent(null, storedForm(await userMessage(chat, message)), await chat.writer());
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @returns {Promise<ReplyTurn | null>} null after an error response was sent
 */
export async function openReplyTurn(request, response) {
    const { body } = request;
    const chat = await chatContext(request, body.history);
    if (!chat) {
        response.status(404).send({ error: { message: `Chat not found: ${body.history}` } });
        return null;
    }
    /** @type {Record<string, any> | null} */
    let message;
    try {
        message = await messageAsked(chat, body);
    } catch (error) {
        if (!(error instanceof NoSuchSpeaker)) throw error;
        response.status(400).send({ error: { message: error.message } });
        return null;
    }
    const prompt = await promptAsked(request, chat, { message, record: stored => recordStored(response, stored) });
    return { chat, isStored: !prompt.isImpersonate && prompt.type !== 'quiet', userMessage: message, quiet: quietOf(body), prompt };
}

/**
 * The message the prompt ends at, which the reply is stored under (or in place of).
 * @param {{ resolvedNodeId?: string | null }} input
 * @param {{ nodeId?: string | null, isContinue: boolean, isSwipe: boolean, messages: number }} turn `messages`: how many the chat has
 * @returns {string | null}
 */
export function anchorOf(input, { nodeId, isContinue, isSwipe, messages }) {
    if (nodeId === undefined) throw new Error('node_id is required (null for the start of the chat)');
    if (nodeId !== null && input.resolvedNodeId == null) throw new Error(`Chat node not found: ${nodeId}`);
    if ((isContinue || isSwipe) && messages === 0) throw new Error('Cannot continue/swipe an empty chat.');
    return nodeId ?? input.resolvedNodeId ?? null;
}

/**
 * Stores the user's message and makes the pending reply that streams and answers are given.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {ReplyTurn} turn
 * @param {object} built
 * @param {string | null} built.anchorNodeId
 * @param {any} built.anchorContent
 * @param {any} built.activations
 * @param {import('./chat-timed-effects.js').TimedEffects | null} [built.timedEffects] after the prompt's scan
 * @param {string} built.name1
 * @param {string} built.name2
 * @param {() => Promise<any>} built.itemize
 * @param {(text: string) => Promise<number>} built.countText
 * @param {{ mainApi: string, source?: string | null, model?: string | null | Promise<string | null> }} generatedBy
 * @param {object[]} warnings
 * @returns {Promise<Record<string, any> | null>} null after an error response was sent
 */
export async function pendingReplyOf(request, response, turn, built, generatedBy, warnings) {
    const { directories } = request.user;
    const { chat, prompt, userMessage: message } = turn;
    if (!turn.isStored) return unstoredReply(readReasoningFormat(directories, prompt.settingsContext));

    let sentNodeId = null;
    if (message) {
        sentNodeId = await storeUserMessage(response, { chat, anchorNodeId: built.anchorNodeId, ref: request.body.message_ref, message });
        if (!sentNodeId) return null;
    }
    // Makes the tab's session before the backend is asked, so that it exists however the reply ends.
    chat.session.actor();
    const anchorNodeId = sentNodeId ?? built.anchorNodeId;
    const { round = null } = response.locals;
    round?.began({ after: anchorNodeId, before: prompt.isContinue ? String(built.anchorContent?.mes ?? '') : '' });
    return {
        chat, directories, anchorNodeId, name2: built.name2, speaker: prompt.speaker, round,
        isSwipe: prompt.isSwipe, isContinue: prompt.isContinue, anchorContent: prompt.isContinue && sentNodeId !== null ? message : built.anchorContent,
        activations: built.activations, sentNodeId, warnings,
        effectChanges: built.timedEffects ? timedEffectChanges(await timedEffectsAt(chat.store.lib.store, prompt.point), built.timedEffects) : [],
        generationStop: response.locals.generationStop,
        itemization: startItemizing(built.itemize),
        countText: built.countText,
        finish: readReplyFinishSettings(directories, { ...generatedBy, settingsContext: prompt.settingsContext, name1: built.name1, name2: built.name2 }),
    };
}
