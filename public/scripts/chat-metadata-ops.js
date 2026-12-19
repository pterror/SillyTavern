import { chat_metadata } from './chat-state.js';
import { currentChatOwner } from './chat-store.js';
import { noteMetadataChangesStored } from './metadata-store.js';
import { getRequestHeaders } from './request-headers.js';
import { applyChanges } from './state-sync.js';

/**
 * @typedef {'before' | 'after' | 'chat' | 'none'} InjectionPosition
 * @typedef {'system' | 'user' | 'assistant'} InjectionRole
 * @typedef {{ text: string, position: InjectionPosition, depth: number, role: InjectionRole, scan: boolean, filter: string | null }} ChatInjection
 *   `filter`: STscript closure from `/inject`; injections with a filter are left out of prompts
 * @typedef {'sticky' | 'cooldown'} TimedEffect
 */

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @returns {Promise<{ owner: { avatar_url: string } | { group_id: string }, answer: any }>}
 */
async function postForOpenChat(path, body) {
    const owner = currentChatOwner();
    if (!owner) throw new Error('postForOpenChat: no character or group selected');
    const response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ...owner, ...body }) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${path} responded ${response.status}: ${answer?.error ?? answer?.reason ?? ''}`);
    return { owner, answer };
}

/**
 * Applies the server's stored `key` to `chat_metadata`. No-op if a different chat has been opened since.
 * @param {{ avatar_url: string } | { group_id: string }} owner
 * @param {string} key
 * @param {unknown} value
 */
function takeStored(owner, key, value) {
    if (value === undefined || JSON.stringify(currentChatOwner()) !== JSON.stringify(owner)) return;
    const changes = { set: { [key]: value }, unset: [] };
    applyChanges(chat_metadata, changes);
    noteMetadataChangesStored(changes);
}

/**
 * Sets prompt injection `id` on the open chat.
 * @param {string} id
 * @param {{ text: string, position?: InjectionPosition, depth?: number, role?: InjectionRole, scan?: boolean }} injection
 *   `position` defaults to 'after' (the story string); 'chat' inserts `depth` messages from the end (default 4);
 *   `role` defaults to 'system'
 */
export async function setChatInjection(id, { text, position, depth, role, scan }) {
    const { owner, answer } = await postForOpenChat('/api/chats/injections/set', { id, text, position, depth, role, scan });
    takeStored(owner, 'script_injects', answer.script_injects);
}

/**
 * Removes injection `id` from the open chat, or all of them.
 * @param {{ id: string } | { all: true }} which
 * @returns {Promise<string[]>} removed ids
 */
export async function removeChatInjections(which) {
    const { owner, answer } = await postForOpenChat('/api/chats/injections/remove', which);
    takeStored(owner, 'script_injects', answer.script_injects);
    return answer.removed ?? [];
}

/**
 * @returns {Promise<Record<string, ChatInjection>>} by id
 */
export async function listChatInjections() {
    return (await postForOpenChat('/api/chats/injections/list', {})).answer.injections ?? {};
}

/**
 * Turns a lorebook entry's timed effect on or off in the open chat. The entry must define that effect.
 * @param {{ book: string, uid: number, effect: TimedEffect, active: boolean }} effect
 */
export async function setTimedEffect({ book, uid, effect, active }) {
    const { owner, answer } = await postForOpenChat('/api/chats/timed-effect/set', { book, uid, effect, active });
    takeStored(owner, 'timedWorldInfo', answer.timedWorldInfo);
}

/**
 * @param {{ book: string, uid: number, effect: TimedEffect }} effect
 * @returns {Promise<{ active: boolean, remaining: number }>} `remaining` is in messages
 */
export async function getTimedEffect({ book, uid, effect }) {
    return (await postForOpenChat('/api/chats/timed-effect/get', { book, uid, effect })).answer;
}
