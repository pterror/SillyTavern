import { chat_metadata } from './chat-state.js';
import { currentChatOwner } from './chat-store.js';
import { noteMetadataChangesStored } from './metadata-store.js';
import { getRequestHeaders } from './request-headers.js';
import { applyChanges } from './state-sync.js';

/**
 * @typedef {'before' | 'after' | 'chat' | 'none'} InjectionPosition
 * @typedef {'system' | 'user' | 'assistant'} InjectionRole
 * @typedef {{ text: string, position: InjectionPosition, depth: number, role: InjectionRole, scan: boolean, filter: string | null }} ChatInjection
 *   `filter`: the STscript closure an injection stored by `/inject` had; one with a filter goes into no prompt
 * @typedef {'sticky' | 'cooldown'} TimedEffect
 */

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @returns {Promise<{ owner: { avatar_url: string } | { group_id: string }, answer: any }>}
 */
async function postForOpenChat(path, body) {
    const owner = currentChatOwner();
    if (!owner) throw new Error('no character or group is selected');
    const response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ...owner, ...body }) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${path} responded ${response.status}: ${answer?.error ?? answer?.reason ?? ''}`);
    return { owner, answer };
}

/**
 * The open chat's metadata holds `key` as the server stored it, unless another chat is open by now.
 * @param {{ avatar_url: string } | { group_id: string }} owner the chat it was stored in
 * @param {string} key
 * @param {unknown} value
 */
function takeStored(owner, key, value) {
    if (value === undefined || JSON.stringify(currentChatOwner()) !== JSON.stringify(owner)) return;
    const changes = { set: { [key]: value }, unset: [], variables: { set: {}, unset: [] } };
    applyChanges(chat_metadata, changes);
    noteMetadataChangesStored(changes);
}

/**
 * Sets the open chat's injection `id`, a text its prompts carry.
 * @param {string} id
 * @param {{ text: string, position?: InjectionPosition, depth?: number, role?: InjectionRole, scan?: boolean }} injection
 *   position: before or after the story string, in the chat at `depth` messages from its end, or nowhere (default
 *   'after'); depth default 4; role default 'system'
 */
export async function setChatInjection(id, { text, position, depth, role, scan }) {
    const { owner, answer } = await postForOpenChat('/api/chats/injections/set', { id, text, position, depth, role, scan });
    takeStored(owner, 'script_injects', answer.script_injects);
}

/**
 * Removes the open chat's injection `id`, or with `all` every one.
 * @param {{ id: string } | { all: true }} which
 * @returns {Promise<string[]>} the ids removed
 */
export async function removeChatInjections(which) {
    const { owner, answer } = await postForOpenChat('/api/chats/injections/remove', which);
    takeStored(owner, 'script_injects', answer.script_injects);
    return answer.removed ?? [];
}

/**
 * @returns {Promise<Record<string, ChatInjection>>} the open chat's injections, by id
 */
export async function listChatInjections() {
    return (await postForOpenChat('/api/chats/injections/list', {})).answer.injections ?? {};
}

/**
 * Starts or ends a timed effect of a lorebook entry in the open chat. The entry has to have the effect.
 * @param {{ book: string, uid: number, effect: TimedEffect, active: boolean }} effect
 */
export async function setTimedEffect({ book, uid, effect, active }) {
    const { owner, answer } = await postForOpenChat('/api/chats/timed-effect/set', { book, uid, effect, active });
    takeStored(owner, 'timedWorldInfo', answer.timedWorldInfo);
}

/**
 * @param {{ book: string, uid: number, effect: TimedEffect }} effect
 * @returns {Promise<{ active: boolean, remaining: number }>} whether a lorebook entry's timed effect is on in the open
 *   chat, and for how many more messages
 */
export async function getTimedEffect({ book, uid, effect }) {
    return (await postForOpenChat('/api/chats/timed-effect/get', { book, uid, effect })).answer;
}
