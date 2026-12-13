import { cardTokenCounts } from './card-token-counts.js';
import { personaImages } from './endpoints/avatars.js';
import { chatTexts, groupTexts, shownTextCounts } from './text-token-counts.js';
import { requestStore } from './user-stores.js';
import { settingsContextOf } from './settings-reads.js';

/**
 * @typedef {object} OpenedChat
 * @property {string | null} avatar null for a group's chat
 * @property {string | null} [groupId]
 * @property {Record<string, any>} [metadata]
 * @property {string | null} at
 * @property {() => Promise<Record<string, any> | null>} card
 */

/**
 * @param {import('express').Request} request
 * @param {OpenedChat} opened
 */
async function openedCardCounts(request, opened) {
    if (opened.avatar === null) return null;
    const card = await opened.card();
    if (!card) return null;
    return cardTokenCounts(request, { avatar: opened.avatar, card, at: opened.at });
}

/**
 * @param {import('express').Request} request
 * @param {OpenedChat} opened
 */
async function openedTextCounts(request, opened) {
    const [group] = opened.groupId ? await (await requestStore(request)).lib.groups([opened.groupId]) : [null];
    return shownTextCounts(request.user.directories, await settingsContextOf(request.user.directories, { avatar: opened.avatar, groupId: opened.groupId, request }), [...chatTexts(opened.metadata), ...groupTexts(group)]);
}

/** @type {Record<string, (request: import('express').Request, opened: OpenedChat, partRequest: any) => Promise<unknown>>} */
const PARTS = {
    card_token_counts: openedCardCounts,
    text_counts: openedTextCounts,
    personas: request => personaImages(request),
};

/**
 * @param {import('express').Request} request
 * @param {OpenedChat} opened
 * @param {unknown} partRequests
 * @returns {Promise<Record<string, unknown>>}
 */
export async function chatOpenParts(request, opened, partRequests, timing) { // TEMP-TIMING: timing param
    if (!partRequests || typeof partRequests !== 'object') return {};
    const names = Object.keys(partRequests).filter(name => Object.hasOwn(PARTS, name));
    const tempStarts = []; // TEMP-TIMING
    const parts = await Promise.all(names.map((name, i) => (tempStarts[i] = performance.now(), PARTS[name](request, opened, /** @type {any} */ (partRequests)[name])).catch((error) => { // TEMP-TIMING: start mark
        console.error(`Could not answer the opened chat's ${name}:`, error);
        return null;
    }).finally(() => timing?.push({ name: `part_${name}`, dur: performance.now() - tempStarts[i] })))); // TEMP-TIMING
    return Object.fromEntries(names.map((name, i) => [name, parts[i]]).filter(([, part]) => part !== null));
}
