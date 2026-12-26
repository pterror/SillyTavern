/**
 * Chats as files, and the start of a window. Everything else about chats goes through `packages/features/chats`.
 */
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';

import { NO_HISTORY } from '../chat-refusals.js';
import { chatContext } from '../chat-request.js';
import { sentDamaged } from '../damaged.js';
import { readForeignChats } from '../foreign-chats.js';
import { TYPE } from '../library-codes.js';
import { presentAt } from '../present.js';
import { readReasoningFormat, splitImportedReasoning } from '../reply-reasoning.js';
import { requireSessionHeader, sessionHeaderOf } from '../request-session.js';
import { idIn, settingsContextOf } from '../settings-reads.js';
import { tabs, uiUser } from '../ui-wiring.js';
import { importUpstreamChat, upstreamChat } from '../upstream-chat.js';
import { requestStore } from '../user-stores.js';

export const router = express.Router();
router.use(requireSessionHeader);

const textOr = (/** @type {unknown} */ given, /** @type {string} */ otherwise) => (typeof given === 'string' && given !== '' ? given : otherwise);

/**
 * @param {any} request
 * @param {unknown} character id
 * @returns {Promise<string | null>} the history that starts with them; null without such a character
 */
async function historyWith(request, character) {
    const id = idIn(character);
    if (id === null) return null;
    const store = await requestStore(request);
    const [entity] = await store.lib.entities([id], { fields: [], lists: [] });
    if (!entity || entity.type !== TYPE.character || entity.binned === true) return null;
    const actor = { user: request.user.profile.handle, session: /** @type {string} */ (sessionHeaderOf(request)) };
    return String((await store.chats.start({ people: [{ character: id }], actor })).tree);
}

/**
 * Adds the chats of the uploaded file, each as a line from the start of `history`, or of the one with only `character`, or
 * from one with who speaks first where nobody present there speaks. `file_type`: `jsonl` for upstream's and Chub's, `json`
 * for other programs'. `user_name`, `character_name`: what messages without a name are called by. Answers
 * `{ ends, failed }`: the last message of each line, and why any others weren't stored.
 */
router.post('/import', async function (request, response) {
    if (!request.file) return response.sendStatus(400);
    const upload = path.join(request.file.destination, request.file.filename);
    try {
        const text = await fs.promises.readFile(upload, 'utf8').finally(() => fs.promises.rm(upload, { force: true }));
        const { history, character: id, file_type: type, user_name: user, character_name: character } = request.body ?? {};
        const chat = await chatContext(request, id === undefined ? history : await historyWith(request, id));
        if (!chat) return response.status(404).send({ error: id === undefined ? NO_HISTORY : 'That character is gone.' });
        if (type !== 'json' && type !== 'jsonl') return response.status(400).send({ error: 'Not a chat file.' });

        const { store, tree, directories, session } = chat;
        const { people } = await presentAt(store.lib, { tree, at: null });
        const read = readForeignChats(text, type, {
            user: textOr(user, 'User'), character: textOr(character, people.length === 1 ? people[0].name : 'Character'),
        });
        if ('error' in read) return response.status(400).send(read);

        const format = readReasoningFormat(directories, await settingsContextOf(directories, { point: { tree, at: null } }));
        const ends = [];
        const failed = [];
        for (const { header, messages } of read) {
            const imported = await importUpstreamChat(store, {
                near: tree,
                header,
                messages: splitImportedReasoning(messages, format),
                name: null,
                actor: session.actor(),
            });
            if (!imported.ok) {
                failed.push(imported.reason);
                continue;
            }
            const end = imported.node_ids.at(-1);
            if (end !== undefined) ends.push({ history: String(imported.tree), message: end });
        }
        return response.send({ ends, failed });
    } catch (error) {
        if (error instanceof SyntaxError) return response.status(400).send({ error: 'Not a chat file.' });
        console.error('Chat import failed:', error);
        return response.sendStatus(500);
    }
});

/**
 * The line of `history` that ends at `node_id` as a file: `format` `jsonl` in upstream's form, or `txt` with who says
 * what, without messages hidden from prompts.
 */
router.post('/export', async function (request, response) {
    try {
        const { history, node_id: nodeId, format } = request.body ?? {};
        const chat = await chatContext(request, history);
        const at = chat && typeof nodeId === 'string' ? (await chat.store.chats.messageOf(chat.tree, nodeId))?.id : undefined;
        const lines = chat && at !== undefined ? await upstreamChat(chat.store, { tree: chat.tree, at }) : null;
        if (!lines) return response.status(404).send({ error: 'Could not find the messages to export.' });
        if (format === 'jsonl') return response.type('application/jsonl').send(lines.map(line => JSON.stringify(line)).join('\n'));
        const said = lines.slice(1).filter(({ is_system: isHidden, mes }) => !isHidden && mes);
        return response.type('text/plain').send(said.map(({ name, mes }) => `${name}: ${String(mes).replace(/\r?\n/g, '\n')}\n\n`).join(''));
    } catch (error) {
        if (await sentDamaged(response, error, 'The chat wasn\'t exported.')) return;
        console.error('Chat export failed:', error);
        return response.sendStatus(500);
    }
});

const TAB_SESSION_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Starts a window's page (`startWindow`). `session`: existing home session; null for a new window, which duplicates the
 * window whose home is `from` when given. Responds with the home session, the chat tab's session and the account.
 */
router.post('/session/start', async function (request, response) {
    try {
        const { session = null, from = null } = request.body ?? {};
        const isKey = (/** @type {unknown} */ key) => key === null || (typeof key === 'string' && TAB_SESSION_KEY.test(key));
        if (!isKey(session) || !isKey(from) || (session !== null && from !== null)) {
            return response.status(400).send({ error: 'invalid window start' });
        }
        const started = await tabs.startWindow(uiUser(request), { home: session, from });
        return response.send({ session: started.home, chat: started.chat, account: request.user.profile.handle });
    } catch (error) {
        console.error('Starting a window failed:', error);
        return response.sendStatus(500);
    }
});
