import { cardTokenCounts } from './card-token-counts.js';
import { personaImagesAnswer } from './endpoints/avatars.js';
import { textTokenCounts } from './text-token-counts.js';
import { settingsContextOf } from './settings-reads.js';
import { metadata_keys } from './authors-note.js';

/**
 * @typedef {object} OpenedChat
 * @property {string | null} avatar null for a group's chat
 * @property {string | null} [groupId]
 * @property {Record<string, any>} [metadata]
 * @property {string | null} at
 * @property {string} chatId
 * @property {() => Promise<Record<string, any> | null>} card
 */

/**
 * @param {import('express').Request} request
 * @param {OpenedChat} opened
 * @param {{ page_macro_context?: unknown }} partRequest
 */
async function openedCardCounts(request, opened, partRequest) {
    if (opened.avatar === null) return null;
    const card = await opened.card();
    if (!card) return null;
    return cardTokenCounts(request, { avatar: opened.avatar, card, at: opened.at, chatId: opened.chatId, sentPageContext: partRequest?.page_macro_context });
}

/**
 * @param {import('express').Request} request
 * @param {OpenedChat} opened
 */
function openedTextTokenCounts(request, opened) {
    return textTokenCounts(request.user.directories, settingsContextOf({ avatar: opened.avatar, groupId: opened.groupId }), { chatNote: String(opened.metadata?.[metadata_keys.prompt] ?? '') });
}

/** @type {Record<string, (request: import('express').Request, opened: OpenedChat, partRequest: any) => Promise<unknown>>} */
const PARTS = {
    card_token_counts: openedCardCounts,
    text_token_counts: openedTextTokenCounts,
    personas: request => personaImagesAnswer(request),
};

/**
 * @param {import('express').Request} request
 * @param {OpenedChat} opened
 * @param {unknown} partRequests
 * @returns {Promise<Record<string, unknown>>}
 */
export async function chatOpenParts(request, opened, partRequests) {
    if (!partRequests || typeof partRequests !== 'object') return {};
    const names = Object.keys(partRequests).filter(name => Object.hasOwn(PARTS, name));
    const answers = await Promise.all(names.map(name => PARTS[name](request, opened, /** @type {any} */ (partRequests)[name]).catch((error) => {
        console.error(`Could not answer the opened chat's ${name}:`, error);
        return null;
    })));
    return Object.fromEntries(names.map((name, i) => [name, answers[i]]).filter(([, answer]) => answer !== null));
}
