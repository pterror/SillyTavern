/**
 * Files that wait to be sent with what is typed at an end of a line.
 */
import { editKey } from '@st/chats/protocol';
import { wireOwnerOf } from './chat-drafts.js';
import { changeUnfinished, unfinishedIn, without } from './unfinished.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('./chat-drafts.js').WireDraftOwner} WireDraftOwner
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {import('@st/chats/protocol').WaitingFile} WaitingFile
 */

const FIELD = 'files';

/** @param {WireDraftOwner} owner */
const keyOf = owner => ('root' in owner ? 'root' : editKey(owner));

/**
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @param {WireDraftOwner} owner
 * @returns {Promise<WaitingFile[]>}
 */
export const filesWaiting = async (lib, tree, owner) => (await unfinishedIn(lib, tree, FIELD))[keyOf(owner)] ?? [];

/**
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @param {WireDraftOwner} owner
 * @param {{ add?: WaitingFile[], remove?: string[] }} change `remove`: by address
 */
export function changeWaitingFiles(lib, tree, owner, { add = [], remove = [] }) {
    return changeUnfinished(lib, tree, FIELD, async (all, write) => {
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
export async function filesSent({ store, tree, draftSent }, messages) {
    const sent = messages.flatMap(({ extra }) => [extra?.media, extra?.files].flatMap(list => (Array.isArray(list) ? list.map(entry => entry?.url) : [])));
    if (sent.length === 0 || !draftSent) return;
    const owner = await wireOwnerOf(store, draftSent.owner);
    if (owner) await changeWaitingFiles(store.lib, tree, owner, { remove: sent });
}

/**
 * Makes a change that may put another state in the place of the one the tab's line ends at, and takes the files waiting
 * there along.
 * @template T
 * @param {Pick<ChatContext['store'], 'lib' | 'chats'>} stores
 * @param {{ tree: bigint, actor: import('./chat-engine.js').Actor }} at
 * @param {() => Promise<T>} change
 * @returns {Promise<T>}
 */
export async function filesFollow({ lib, chats }, { tree, actor }, change) {
    const all = await unfinishedIn(lib, tree, FIELD);
    if (actor.session == null || Object.keys(all).length === 0) return change();
    const endIn = async (/** @type {bigint} */ history) => wireOwnerOf({ chats }, await chats.endOwner({ tree: history, actor }));
    const from = await endIn(tree);
    const files = /** @type {WaitingFile[]} */ (from === null ? [] : all[keyOf(from)] ?? []);
    const done = await change();
    if (from === null || files.length === 0) return done;

    const now = (await chats.pointer(actor.session))?.tree ?? tree;
    const to = await endIn(now);
    if (to === null || (now === tree && keyOf(to) === keyOf(from))) return done;
    await changeWaitingFiles(lib, now, to, { add: files });
    const [isThere] = await lib.entities([tree], { fields: [], lists: [] });
    if (isThere) await changeWaitingFiles(lib, tree, from, { remove: files.map(({ entry }) => entry.url) });
    return done;
}
