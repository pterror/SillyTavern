/**
 * Messages from files of other programs.
 */
import fs from 'node:fs';
import path from 'node:path';

import { NO_CHARACTER } from './chat-refusals.js';
import { readForeignChats } from './foreign-chats.js';
import { areCharacters } from './messages-as.js';
import { playedAt } from './played.js';
import { readReasoningFormat, splitImportedReasoning } from './reply-reasoning.js';
import { settingsContextOf } from './settings-reads.js';
import { importUpstreamChat } from './upstream-chat.js';
import { userStore } from './user-stores.js';

const NOT_READ = { refused: 'This file has no messages that can be read.' };

/**
 * Adds the messages of the uploaded file, each line of them from the start with only the character, or from one with who
 * speaks first where the character never does. Messages without a name are the character's, or of whom the user plays in
 * the tab.
 * @param {import('@st/server-ui').ActionContext} context
 * @param {{ character: string }} payload
 * @returns {Promise<import('@st/chats/server').Written>}
 */
export async function importMessages({ user, upload, actsFor, device }, { character }) {
    if (!upload) return { refused: 'Choose a file.' };
    const type = path.extname(upload.name).slice(1).toLowerCase();
    if (type !== 'json' && type !== 'jsonl') return NOT_READ;
    const directories = /** @type {import('./users.js').UserDirectoryList} */ (/** @type {unknown} */ (user.directories));
    const store = await userStore(directories, user.handle);
    if (!await areCharacters(store.lib, [character])) return { refused: NO_CHARACTER };

    const id = BigInt(character);
    const played = (await playedAt(directories, { tab: { actsFor, device } })).id;
    const names = await store.people.speakers(played === null ? [id] : [id, played], { shown: true });
    const nameOf = (/** @type {bigint | null} */ who) => (who === null ? undefined : names.get(who)?.name);
    let read;
    try {
        const text = await fs.promises.readFile(upload.path, 'utf8');
        read = readForeignChats(text, type, { user: nameOf(played) || 'User', character: nameOf(id) || 'Character' });
    } catch (error) {
        if (error instanceof SyntaxError) return NOT_READ;
        throw error;
    }
    if ('error' in read) return NOT_READ;

    const actor = { user: user.handle, session: null };
    const { tree } = await store.chats.start({ people: [{ character: id }], actor });
    const format = readReasoningFormat(directories, await settingsContextOf(directories, { point: { tree, at: null } }));
    const ends = [];
    const failed = [];
    for (const { header, messages } of read) {
        const imported = await importUpstreamChat(store, {
            near: tree, header, messages: splitImportedReasoning(messages, format), name: null, actor,
        });
        if (!imported.ok) {
            failed.push(imported.reason);
            continue;
        }
        const end = imported.node_ids.at(-1);
        if (end !== undefined) ends.push({ history: String(imported.tree), message: end });
    }
    return { outcome: { ends, failed } };
}
