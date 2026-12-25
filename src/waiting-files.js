/**
 * Files that wait to be sent with what is typed at an end of a line.
 */
import { editKey } from '@st/chats/protocol';
import { wireOwnerOf } from './chat-drafts.js';
import { changeUnfinished, unfinishedIn, without } from './unfinished.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('./chat-drafts.js').WireDraftOwner} WireDraftOwner
 * @typedef {import('@st/chats/protocol').WaitingFile} WaitingFile
 */

const FIELD = 'files';

/** @param {WireDraftOwner} owner */
const keyOf = owner => ('root' in owner ? 'root' : editKey(owner));

/**
 * @param {ChatContext} chat
 * @param {WireDraftOwner} owner
 * @returns {Promise<WaitingFile[]>}
 */
export const filesWaiting = async (chat, owner) => (await unfinishedIn(chat, FIELD))[keyOf(owner)] ?? [];

/**
 * @param {ChatContext} chat
 * @param {WireDraftOwner} owner
 * @param {{ add?: WaitingFile[], remove?: string[] }} change `remove`: by address
 */
export function changeWaitingFiles(chat, owner, { add = [], remove = [] }) {
    return changeUnfinished(chat, FIELD, async (all, write) => {
        const key = keyOf(owner);
        const now = /** @type {WaitingFile[]} */ (all[key] ?? []);
        const gone = new Set([...remove, ...add.map(({ entry }) => entry.url)]);
        const next = [...now.filter(({ entry }) => !gone.has(entry.url)), ...add];
        if (next.length === 0 && now.length === 0) return;
        await write(next.length === 0 ? without(all, key) : { ...all, [key]: next });
    });
}

/**
 * Takes the files that stored messages have out of what waits where they were typed.
 * @param {ChatContext} chat
 * @param {Record<string, any>[]} messages
 */
export async function filesSent(chat, messages) {
    const sent = messages.flatMap(({ extra }) => [extra?.media, extra?.files].flatMap(list => (Array.isArray(list) ? list.map(entry => entry?.url) : [])));
    if (sent.length === 0 || !chat.draftSent) return;
    const owner = await wireOwnerOf(chat.store, chat.draftSent.owner);
    if (owner) await changeWaitingFiles(chat, owner, { remove: sent });
}
