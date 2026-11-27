import fs from 'node:fs';
import { pageContextOf } from '../macro-context.js';
import path from 'node:path';

import readline from 'node:readline';

import express from 'express';
import sanitize from 'sanitize-filename';

import validateAvatarUrlMiddleware, { forbiddenRegExp } from '../middleware/validateFileName.js';
import {
    humanizedDateTime,
    tryParse,
    formatBytes,
} from '../util.js';
import { triggerAutoSave } from './settings.js';
import { readAllSettings, writeSettingsKeys } from '../settings-store.js';
import { readUserSettings, settingsContextOf } from '../settings-reads.js';
import { selectedGreeting } from '../tab-views.js';
import { hashGreetingText } from '../greeting-ops.js';
import { applyPageWrites } from '../page-writes.js';
import { storedMessagesOf } from '../stored-messages.js';
import { chatLinks, storedChatLinks } from '../chat-links.js';
import { requestStore } from '../user-stores.js';
import { chatContext, chatNamePosition, compatChatIdOf, isOwnChat, openChatNamed, ownOf } from '../chat-request.js';
import { groupObjects } from './groups.js';
import { wholeCharacter } from './characters.js';
import { chatOpenParts } from '../chat-open-parts.js';
import { countedFirstMessageState, countSent, storedMessageCounts } from '../message-count-service.js';
import { chatMacroOwner, draftWithMacros, scopeMacroValues, sentMacroValues, storedMessageMacros } from '../message-macros.js';
import { storedAuthorship } from '../message-authorship.js';
import { textTokenCounts } from '../text-token-counts.js';
import { metadata_keys } from '../authors-note.js';
import { SESSION_DELETED_HEADER, requireSessionHeader, sessionHeaderOf } from '../request-session.js';
import { pageNameStyles, ui, uiUser } from '../ui-wiring.js';
import { CHATS_NAME_STYLES, CHAT_NAME_STYLES, RECENT_NAME_STYLES } from '../../public/scripts/name-scopes.js';
import { pageSettingsHash } from '../settings-hash.js';
import { ChatEngine, PlaceError, insertPositionOf, storedForm } from '../chat-engine.js';
import { TYPE } from '../library-engine.js';
import { draftOwnerOf, endDraft, opensChat } from '../chat-drafts.js';
import { baseOf } from '../draft-merge.js';
import { readReasoningFormat, splitImportedReasoning } from '../reply-reasoning.js';

/**
 * @param {unknown} error
 * @returns {error is { code: string }}
 */
function hasErrorCode(error) {
    return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string';
}

export const CHAT_BACKUPS_PREFIX = 'chat_';

/**
 * Gets a preview message from a chat message string.
 * @param {string} [lastMessage] - The message to truncate
 * @returns {string} A truncated preview of the last message or empty string if no messages
 */
function getPreviewMessage(lastMessage) {
    const strlen = 400;

    if (lastMessage == null || lastMessage === '') {
        return '';
    }

    return lastMessage.length > strlen
        ? '...' + lastMessage.substring(lastMessage.length - strlen)
        : lastMessage;
}

/**
 * @typedef {object} OobaChatData
 * @property {string[][]} data_visible
 */

/**
 * Imports a chat from Ooba's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {OobaChatData} jsonData JSON data
 * @returns {string} Chat data
 */
function importOobaChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const arr of jsonData.data_visible) {
        if (arr[0]) {
            const userMessage = {
                name: userName,
                is_user: true,
                send_date: new Date().toISOString(),
                mes: arr[0],
                extra: {},
            };
            chat.push(userMessage);
        }
        if (arr[1]) {
            const charMessage = {
                name: characterName,
                is_user: false,
                send_date: new Date().toISOString(),
                mes: arr[1],
                extra: {},
            };
            chat.push(charMessage);
        }
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * @typedef {object} AgnaiChatData
 * @property {{ userId?: string, msg: string }[]} messages
 */

/**
 * Imports a chat from Agnai's format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {AgnaiChatData} jsonData Chat data
 * @returns {string} Chat data
 */
function importAgnaiChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.messages) {
        const isUser = message.userId != null && message.userId !== '';
        chat.push({
            name: isUser ? userName : characterName,
            is_user: isUser,
            send_date: new Date().toISOString(),
            mes: message.msg,
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * @typedef {object} CAIChatHistory
 * @property {{ src: { is_human: boolean }, text: string }[]} msgs
 */

/**
 * @typedef {object} CAIChatData
 * @property {{ histories?: CAIChatHistory[] }} histories
 */

/**
 * Imports a chat from CAI Tools format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {CAIChatData} jsonData JSON data
 * @returns {string[]} Converted data, one serialized chat (joined JSONL) per history
 */
function importCAIChat(userName, characterName, jsonData) {
    /**
     * Converts the chat data to suitable format.
     * @param {CAIChatHistory} history Imported chat data
     * @returns {object[]} Converted chat data
     */
    function convert(history) {
        const starter = {
            chat_metadata: {},
            user_name: 'unused',
            character_name: 'unused',
        };

        const historyData = history.msgs.map((msg) => ({
            name: msg.src.is_human ? userName : characterName,
            is_user: msg.src.is_human,
            send_date: new Date().toISOString(),
            mes: msg.text,
            extra: {},
        }));

        return [starter, ...historyData];
    }

    const newChats = (jsonData.histories.histories ?? []).map(history => convert(history).map(obj => JSON.stringify(obj)).join('\n'));
    return newChats;
}

/**
 * @typedef {object} KoboldLiteChatData
 * @property {{ chatname: string, chatopponent: string }} savedsettings
 * @property {string[]} actions
 * @property {string} [prompt]
 */

/**
 * Imports a chat from Kobold Lite format.
 * @param {string} _userName User name
 * @param {string} _characterName Character name
 * @param {KoboldLiteChatData} data JSON data
 * @returns {string} Chat data
 */
function importKoboldLiteChat(_userName, _characterName, data) {
    const inputToken = '{{[INPUT]}}';
    const outputToken = '{{[OUTPUT]}}';

    /** @param {string} msg */
    function processKoboldMessage(msg) {
        const isUser = msg.includes(inputToken);
        return {
            name: isUser ? userName : characterName,
            is_user: isUser,
            mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(),
            send_date: new Date().toISOString(),
            extra: {},
        };
    }

    // Create the header
    const userName = String(data.savedsettings.chatname);
    const characterName = String(data.savedsettings.chatopponent).split('||$||')[0];
    const header = {
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    };
    // Format messages
    const formattedMessages = data.actions.map(processKoboldMessage);
    // Add prompt if available
    if (data.prompt != null && data.prompt !== '') {
        formattedMessages.unshift(processKoboldMessage(data.prompt));
    }
    // Combine header and messages
    const chatData = [header, ...formattedMessages];
    return chatData.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * Flattens `msg` and `swipes` data from Chub Chat format.
 * Only changes enough to make it compatible with the standard chat serialization format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {string[]} lines serialised JSONL data
 * @returns {string} Converted data
 */
function flattenChubChat(userName, characterName, lines) {
    /** @param {unknown} swipe */
    function flattenSwipe(swipe) {
        return (swipe && typeof swipe === 'object' && 'message' in swipe) ? swipe.message : swipe;
    }

    /** @param {string} line */
    function convert(line) {
        const lineData = tryParse(line);
        if (!lineData) return line;

        if (lineData.mes && lineData.mes.message) {
            lineData.mes = lineData?.mes.message;
        }

        if (lineData?.swipes && Array.isArray(lineData.swipes)) {
            lineData.swipes = lineData.swipes.map((/** @type {unknown} */ swipe) => flattenSwipe(swipe));
        }

        return JSON.stringify(lineData);
    }

    return lines.map(convert).join('\n');
}

/**
 * @typedef {object} RisuChatData
 * @property {{ message: { role: string, name?: string, time?: number|string, data?: string }[] }} data
 */

/**
 * Imports a chat from RisuAI format.
 * @param {string} userName User name
 * @param {string} characterName Character name
 * @param {RisuChatData} jsonData Imported chat data
 * @returns {string} Chat data
 */
function importRisuChat(userName, characterName, jsonData) {
    /** @type {object[]} */
    const chat = [{
        chat_metadata: {},
        user_name: 'unused',
        character_name: 'unused',
    }];

    for (const message of jsonData.data.message) {
        const isUser = message.role === 'user';
        chat.push({
            name: message.name ?? (isUser ? userName : characterName),
            is_user: isUser,
            send_date: new Date(Number(message.time ?? Date.now())).toISOString(),
            mes: message.data ?? '',
            extra: {},
        });
    }

    return chat.map(obj => JSON.stringify(obj)).join('\n');
}

/**
 * @typedef {Object} ChatInfo
 * @property {string} [file_id] - The name of the chat file (without extension)
 * @property {string} [file_name] - The name of the chat file (with extension)
 * @property {string} [file_size] - The size of the chat file in a human-readable format
 * @property {number} [chat_items] - The number of chat items in the file
 * @property {string} [mes] - The last message in the chat
 * @property {number|string} [last_mes] - The timestamp of the last message
 * @property {object} [chat_metadata] - Additional chat metadata
 * @property {boolean} [match] - Whether the chat matches the search criteria
 */

/**
 * Reads the information from a chat file.
 * @param {string} pathToFile - Path to the chat file
 * @param {Record<string, unknown>} additionalData - Additional data to include in the result
 * @param {boolean} withMetadata - Whether to read chat metadata
 * @param {ChatMatchFunction|null} matcher - Optional function to match messages
 * @returns {Promise<ChatInfo>}
 *
 * @typedef {(textArray: (string|null)[]) => boolean} ChatMatchFunction
 */
export async function getChatInfo(pathToFile, additionalData = {}, withMetadata = false, matcher = null) {
    const parsedPath = path.parse(pathToFile);
    const hasMatcher = (typeof matcher === 'function');

    // A chat that is deleted while a scan is running is not an error: treat it like a corrupted chat and move on.
    const chatVanished = () => {
        console.warn('Chat file was deleted while it was being scanned:', pathToFile);
        return /** @type {ChatInfo} */ ({ match: false });
    };

    let stats;
    try {
        stats = await fs.promises.stat(pathToFile);
    } catch (error) {
        if (hasErrorCode(error) && error.code === 'ENOENT') {
            return chatVanished();
        }
        throw error;
    }

    /** @type {ChatInfo} */
    const chatData = {
        match: false,
        file_id: parsedPath.name,
        file_name: parsedPath.base,
        file_size: formatBytes(stats.size),
        chat_items: 0,
        mes: '[The chat is empty]',
        last_mes: stats.mtimeMs,
        ...additionalData,
    };

    if (stats.size === 0) {
        return chatData;
    }

    return new Promise((res, rej) => {
        const fileStream = fs.createReadStream(pathToFile);

        // The file can still disappear between the stat above and the stream opening
        fileStream.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        });

        const rl = readline.createInterface({
            input: fileStream,
            crlfDelay: Infinity,
        });

        // readline re-emits input stream errors; without a listener the emit throws
        rl.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
            if (error.code === 'ENOENT') {
                res(chatVanished());
                return;
            }
            rej(error);
        });

        /** @type {string|undefined} */
        let lastLine;
        let itemCounter = 0;
        let hasAnyMatch = false;
        /** @type {string[]} */
        let matchBuffer = [];
        rl.on('line', (line) => {
            if (withMetadata && itemCounter === 0) {
                const jsonData = tryParse(line);
                if (jsonData && typeof jsonData.chat_metadata === 'object' && jsonData.chat_metadata !== null) {
                    chatData.chat_metadata = jsonData.chat_metadata;
                }
            }
            // Skip matching if any match was already found
            if (hasMatcher && !hasAnyMatch && itemCounter > 0) {
                const jsonData = tryParse(line);
                if (jsonData) {
                    matchBuffer.push(jsonData.mes || '');
                    if (matcher(matchBuffer)) {
                        hasAnyMatch = true;
                        matchBuffer = [];
                    }
                }
            }
            itemCounter++;
            lastLine = line;
        });
        rl.on('close', () => {
            if (lastLine != null && lastLine !== '') {
                const jsonData = tryParse(lastLine);
                if (jsonData && (jsonData.name || jsonData.character_name || jsonData.chat_metadata)) {
                    chatData.chat_items = (itemCounter - 1);
                    chatData.mes = jsonData.mes || '[The message is empty]';
                    chatData.last_mes = jsonData.send_date || new Date(Math.round(stats.mtimeMs)).toISOString();
                    chatData.match = hasMatcher ? hasAnyMatch : true;

                    res(chatData);
                } else {
                    // The last line is unparseable or lacks known fields (e.g. a truncated write or an external edit).
                    // Resolve a degraded preview from the stat data instead of hiding an otherwise intact chat
                    // from the chat list, search and recents.
                    console.warn('Found an invalid or corrupted last line in a chat file:', pathToFile);
                    // Exclude both the metadata line and the unreadable trailing line.
                    chatData.chat_items = Math.max(itemCounter - 2, 0);
                    chatData.mes = '[The message is empty]';
                    chatData.match = hasMatcher ? hasAnyMatch : true;
                    res(chatData);
                }
            } else {
                // The file was truncated after the stat reported a non-zero size; treat it like an empty chat
                res(chatData);
            }
        });
    });
}


export const router = express.Router();
router.use(requireSessionHeader);

/**
 * What became of a draft the page asked to keep: kept, laid over whatever else was written in it since the text it was
 * written over; not kept because what it follows is gone; null when it could not be kept now, to be asked again
 * @typedef {'saved' | 'missing' | null} DraftLeft
 */

/**
 * @param {import('express').Request} request
 * @param {unknown} given `{ owner, text, changes, tab?, change? }` (`DraftSave`), with `avatar_url` or `group_id` when
 *   it is another chat than the request's
 * @returns {Promise<{ left: DraftLeft, text?: string }>} text: the draft now, when kept
 */
async function keepDraft(request, given) {
    if (given === null || typeof given !== 'object') return { left: null };
    const draft = /** @type {Record<string, any>} */ (given);
    if (typeof draft.text !== 'string') return { left: null };
    try {
        const named = draft.avatar_url !== undefined || draft.group_id !== undefined;
        const from = named ? draft : request.body;
        if (typeof from.avatar_url === 'string' && forbiddenRegExp.test(from.avatar_url)) return { left: 'missing' };
        const chat = await chatOf(request, from);
        if (!chat) return { left: 'missing' };
        const card = draft.owner && typeof draft.owner === 'object' && typeof draft.owner.avatar === 'string' ? draft.owner.avatar : null;
        /** @returns {Promise<{ left: DraftLeft, text?: string }>} */
        const keep = async () => {
            const owner = await draftOwnerOf(chat, draft.owner);
            if (!owner) return { left: 'missing' };
            const save = { text: draft.text, changes: draft.changes, ...(typeof draft.tab === 'string' ? { tab: draft.tab } : {}), ...(typeof draft.change === 'string' ? { change: draft.change } : {}) };
            const saved = await chat.store.chats.saveDraft({ tree: chat.tree, owner, save, actor: chat.session.actor() });
            if (saved === null) {
                console.warn('A draft was not kept: its changes do not fit its text');
                return { left: null };
            }
            return { left: 'saved', text: saved };
        };
        // A greeting's draft is written in its card's lane, as the card's writes are, so it is never kept after a
        // write that takes the greeting away (`writeCard`)
        return card === null ? await keep() : await chat.store.lib.serialized(TYPE.character, card, keep);
    } catch (error) {
        console.error('A draft was not kept:', error);
        return { left: null };
    }
}

/**
 * An action that takes the person away from where their chat ended, or that opens a chat with drafts the page holds
 * unconfirmed, carries those drafts as `leaving`: each kept before the action is answered. Best effort: a draft not
 * kept never fails the action. The answer's `left` names each draft carried (its chat, owner, the text and the `tab`
 * it was carried with) with what became of it, and the draft as it is now.
 */
router.use(async function keepLeavingDrafts(request, response, next) {
    const leaving = request.body?.leaving;
    if (request.method !== 'POST' || !Array.isArray(leaving)) return next();
    const left = [];
    for (const draft of leaving) {
        const kept = await keepDraft(request, draft);
        const named = draft && typeof draft === 'object' ? draft : {};
        const chat = typeof named.group_id === 'string' ? { group_id: named.group_id } : typeof named.avatar_url === 'string' ? { avatar_url: named.avatar_url } : {};
        left.push({ ...chat, owner: named.owner, sent: named.text, ...(typeof named.tab === 'string' ? { tab: named.tab } : {}), ...(typeof named.change === 'string' ? { change: named.change } : {}), ...kept });
    }
    response.locals.left = left;
    next();
});

/**
 * @param {import('express').Request} request
 * @param {{ avatar_url?: unknown, group_id?: unknown }} [body]
 */
function chatOf(request, body = request.body ?? {}) {
    return chatContext(request, { avatar: body.avatar_url, group: body.group_id });
}

/**
 * @param {unknown} name
 */
function chatName(name) {
    return String(name ?? '').replace(/\.jsonl$/, '');
}

/**
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {{ withMetadata?: boolean }} [o]
 */
async function chatListOf(chat, { withMetadata = false } = {}) {
    const rows = [];
    /** @type {string | undefined} */
    let after;
    for (;;) {
        const page = await chat.store.chats.chatList({ tree: chat.tree, session: chat.session.reader().session ?? undefined, after, limit: 500, withMetadata });
        const ids = await chat.store.chats.chatIdsOf(chat.tree, page.rows);
        rows.push(...page.rows.map((r, i) => ({ ...r, file_id: ids[i], label: r.name ?? null })));
        if (!page.more || page.rows.length === 0) return rows;
        after = page.rows[page.rows.length - 1].position;
    }
}

/**
 * @param {any[]} messages
 * @returns {{ edits: { edit: { node_id: string, content?: Record<string, any>, patch?: Record<string, any> }, where: { index: number, swipe?: number } }[], notSaved: { index: number, swipe?: number, reason: string }[] }}
 */
export function compatChatEdits(messages) {
    /** @type {{ edit: { node_id: string, content?: Record<string, any>, patch?: Record<string, any> }, where: { index: number, swipe?: number } }[]} */
    const edits = [];
    /** @type {{ index: number, swipe?: number, reason: string }[]} */
    const notSaved = [];
    const named = new Set();
    const idOf = (/** @type {unknown} */ v) => (v === null || v === undefined || v === '' ? null : String(v));
    const add = (/** @type {string} */ nodeId, /** @type {Record<string, any>} */ edit, /** @type {{ index: number, swipe?: number }} */ where) => {
        if (named.has(nodeId)) {
            notSaved.push({ ...where, reason: 'named twice' });
            return;
        }
        named.add(nodeId);
        edits.push({ edit: { node_id: nodeId, ...edit }, where });
    };
    for (const [index, msg] of messages.entries()) {
        if (!msg || typeof msg !== 'object') {
            notSaved.push({ index, reason: 'not a message' });
            continue;
        }
        const swipes = Array.isArray(msg.swipes) ? msg.swipes : null;
        const info = Array.isArray(msg.swipe_info) ? msg.swipe_info : [];
        const displayedSwipeId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
        const id = idOf(msg.node_id);
        const displayedSlot = swipes ? idOf(info[displayedSwipeId]?.node_id) : null;
        if (id === null) notSaved.push({ index, reason: 'no id' });
        else if (displayedSlot !== null && displayedSlot !== id) notSaved.push({ index, reason: 'the shown swipe names another message' });
        else add(id, { content: storedForm(msg) }, { index });
        if (!swipes) continue;
        for (let k = 0; k < swipes.length; k++) {
            if (k === displayedSwipeId || typeof swipes[k] !== 'string') continue;
            const slot = info[k] && typeof info[k] === 'object' ? info[k] : {};
            const slotId = idOf(slot.node_id);
            if (slotId === null) {
                notSaved.push({ index, swipe: k, reason: 'no id' });
                continue;
            }
            /** @type {Record<string, any>} */
            const patch = { mes: swipes[k] };
            for (const key of ['send_date', 'gen_started', 'gen_finished']) if (slot[key] !== undefined) patch[key] = slot[key];
            if (slot.extra && typeof slot.extra === 'object' && !Array.isArray(slot.extra)) patch.extra = slot.extra;
            add(slotId, { patch }, { index, swipe: k });
        }
    }
    return { edits, notSaved };
}

/**
 * Stores a whole chat array (upstream's `/group/save`) at the chat `name` names, as
 * node-addressed changes: the messages and alternatives it names by id are edited where they differ
 * (`compatChatEdits()`), a message with no id is stored where the array has it (`placeNewMessages()`), and its
 * header's `chat_metadata` is the state at the chat's last message (keys and variables it lacks removed), as
 * upstream's save replaces the file. What names an id ambiguously, an alternative with no id, or a message with no
 * stored message before it is answered in `not_saved`; a message of the chat the array leaves out is not deleted
 * (answered in `not_deleted`). A chat that holds nothing yet takes the array whole, as upstream writes a new file: a name naming
 * nothing (or any name with `unique`) is a new chat labelled so, the request's session put at its end (not moved
 * with `unique`: a branch made beside the chat); the request's own conversation, empty, is stored and the session put
 * at its end. No name: the request's own conversation. A header
 * whose `integrity` isn't the request's session is refused unless `force` (a chat the save makes isn't checked).
 * Answers `file_name`, the compat chat id of the chat saved.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string} name
 * @param {any[]} chatData
 * @returns {Promise<{ status: number, body: Record<string, any> }>}
 */
async function saveCompatChat(request, response, chat, name, chatData) {
    const { chats } = chat.store;
    const actor = chat.session.actor();
    if (chatData.length === 0) return { status: 200, body: { ok: true, file_name: name || await compatChatIdOf(chat) } };
    const header = chatData[0] && typeof chatData[0] === 'object' ? chatData[0] : {};
    const metadata = header.chat_metadata && typeof header.chat_metadata === 'object' && !Array.isArray(header.chat_metadata) ? { ...header.chat_metadata } : {};
    const messages = chatData.slice(1);
    const own = chat.session.reader().session;
    const unique = request.body.unique === true;
    const found = name === '' || name === own || unique ? null : await chats.resolveChatName({ tree: chat.tree, name, own: ownOf(chat) });
    const isOwn = name === '' || name === own || (found !== null && await isOwnChat(chat, found));

    if (!isOwn && found === null) {
        const imported = await chats.importChat({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, name, messages, metadata, actor });
        if (!imported.ok) return { status: 400, body: { error: imported.reason } };
        if (!unique) await chats.goTo({ tree: chat.tree, node_id: imported.node_ids[imported.node_ids.length - 1] ?? null, actor });
        chat.session.setHeaders(response, { moved: !unique });
        return {
            status: 200,
            body: {
                ok: true, integrity: actor.session, file_name: await chats.bookmarkChatId(chat.tree, /** @type {bigint} */ (imported.bookmark)),
                assigned_node_ids: imported.node_ids.map((node_id, index) => ({ index, node_id })),
            },
        };
    }

    const incoming = metadata.integrity;
    const unstored = isOwn && await chats.sessionId(own ?? undefined) === null;
    if (request.body.force !== true && !unstored && typeof incoming === 'string' && incoming !== actor.session) {
        return { status: 400, body: { error: 'integrity' } };
    }
    const at = isOwn ? await chats.landingOf(chat.tree, actor) : await chatNamePosition(chat, name);
    if (at === undefined) return { status: 400, body: { error: 'not_found' } };
    const fileName = isOwn ? await compatChatIdOf(chat)
        : found !== null && 'bookmark' in found ? await chats.bookmarkChatId(chat.tree, found.bookmark) : await chats.conversationName(String(found?.session), String(found?.session), chat.tree);

    if (at === null && isOwn && messages.length > 0) {
        const imported = await chats.importChat({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, name: null, messages, metadata, actor, bookmark: false });
        if (!imported.ok) return { status: 400, body: { error: imported.reason } };
        const last = imported.node_ids.length ? imported.node_ids[imported.node_ids.length - 1] : null;
        await chats.goTo({ tree: chat.tree, node_id: last, actor });
        chat.session.setHeaders(response, { moved: true });
        return {
            status: 200,
            body: {
                ok: true, integrity: actor.session, file_name: await compatChatIdOf(chat),
                assigned_node_ids: imported.node_ids.map((node_id, index) => ({ index, node_id })),
            },
        };
    }

    const { edits, notSaved: rejectedEdits } = compatChatEdits(messages);
    if (edits.length) {
        const result = await chats.editMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, edits: edits.map(e => e.edit), actor, writer: chat.writer?.('upstream') ?? null });
        const where = new Map(edits.map(e => [e.edit.node_id, e.where]));
        for (const r of result.rejected) rejectedEdits.push({ ...(where.get(r.node_id) ?? { index: -1 }), reason: r.reason });
    }
    const placed = await placeNewMessages(chat, messages, actor);
    const notSaved = [...rejectedEdits.filter(n => n.swipe !== undefined || n.reason !== 'no id'), ...placed.notSaved];
    const sent = new Set();
    for (const m of messages) {
        if (m?.node_id != null) sent.add(String(m.node_id));
        for (const info of Array.isArray(m?.swipe_info) ? m.swipe_info : []) if (info?.node_id != null) sent.add(String(info.node_id));
    }
    const loaded = at === null ? null : await chats.load({ tree: chat.tree, at, session: actor.session });
    const notDeleted = (loaded?.messages ?? []).map(m => String(m.node_id)).filter(id => !sent.has(id));

    const there = await chats.stateAt({ tree: chat.tree, at, session: actor.session });
    const current = there && 'state' in there ? there.state : {};
    const unset = Object.keys(current).filter(k => !Object.hasOwn(metadata, k));
    const had = current.variables && typeof current.variables === 'object' ? Object.keys(current.variables) : [];
    const sentVariables = metadata.variables && typeof metadata.variables === 'object' && !Array.isArray(metadata.variables) ? metadata.variables : null;
    const variables = { unset: sentVariables ? had.filter(v => !Object.hasOwn(sentVariables, v)) : [] };
    await chats.mergeMetadata({ tree: chat.tree, at, set: metadata, unset, variables, actor });
    chat.session.setHeaders(response, { moved: placed.moved });

    if (notSaved.length) console.warn(`[chats/save] A save of "${name}" left out what it names by no id or ambiguously:`, JSON.stringify(notSaved));
    if (notDeleted.length) console.warn(`[chats/save] A save of "${name}" leaves out messages of the chat, which aren't deleted:`, JSON.stringify(notDeleted));
    return {
        status: 200,
        body: {
            ok: true, integrity: actor.session, file_name: fileName,
            ...(notSaved.length ? { not_saved: notSaved } : {}),
            ...(notDeleted.length ? { not_deleted: notDeleted } : {}),
        },
    };
}

/**
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {any[]} messages
 * @param {object} actor
 * @returns {Promise<{ moved: boolean, notSaved: { index: number, reason: string }[] }>}
 */
async function placeNewMessages(chat, messages, actor) {
    const { chats } = chat.store;
    const idOf = (/** @type {any} */ m) => (m && typeof m === 'object' && m.node_id !== null && m.node_id !== undefined && m.node_id !== '' ? String(m.node_id) : null);
    /** @type {{ index: number, reason: string }[]} */
    const notSaved = [];
    let moved = false;
    for (let i = 0; i < messages.length;) {
        if (idOf(messages[i]) !== null || !messages[i] || typeof messages[i] !== 'object') {
            i++;
            continue;
        }
        let end = i;
        while (end < messages.length && idOf(messages[end]) === null && messages[end] && typeof messages[end] === 'object') end++;
        const run = messages.slice(i, end);
        const after = i > 0 ? idOf(messages[i - 1]) : null;
        const before = end < messages.length ? idOf(messages[end]) : null;
        const reject = (/** @type {string} */ reason) => run.forEach((_, k) => notSaved.push({ index: i + k, reason }));
        if (after === null) {
            reject('no stored message before it');
        } else if (before === null) {
            const added = await chats.appendMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, contents: run.map(storedForm), actor, writer: chat.writer?.('upstream') ?? null });
            if (added.ok) moved = true;
            else reject(added.reason ?? 'not stored');
        } else {
            let anchor = after;
            for (const [k, m] of run.entries()) {
                const grafted = await chats.graftMessage({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after: anchor, before, content: storedForm(m), actor, writer: chat.writer?.('upstream') ?? null });
                if (!grafted.ok) {
                    run.slice(k).forEach((_, j) => notSaved.push({ index: i + k + j, reason: grafted.reason ?? 'not stored' }));
                    break;
                }
                anchor = grafted.node_id;
            }
        }
        i = end;
    }
    return { moved, notSaved };
}

/**
 * @param {import('express').Request} request
 * @param {{ character: string|null, group: string|null }} opened
 * @returns {Promise<{ active_character: string|null, active_group: string|null, settings_hash?: number }>}
 */
async function recordLastOpened(request, opened) {
    const directories = request.user.directories;
    const current = readUserSettings(directories, ['active_character', 'active_group']);
    const stored = { active_character: opened.character, active_group: opened.group };
    if ((current.active_character ?? null) === stored.active_character && (current.active_group ?? null) === stored.active_group) {
        return stored;
    }
    await writeSettingsKeys(directories, stored);
    triggerAutoSave(request.user.profile.handle, request.user.directories);
    return { ...stored, settings_hash: pageSettingsHash(readAllSettings(directories)) };
}

/**
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 */
function firstMessageStateForPage(request, chat) {
    const owner = chat.groupId === null ? { avatar: chat.avatar } : { groupId: chat.groupId };
    return countedFirstMessageState(request.user.directories, { store: chat.store, tree: chat.tree, actor: chat.session.reader(), owner, pageContext: pageContextOf(request) });
}

/**
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string} avatar
 * @returns {Promise<{ id: number } | null>} the greeting the tab's character info shows, while the card has it
 */
async function selectedGreetingOf(chat, avatar) {
    const tab = chat.session.header;
    if (!tab || tab === 'none') return null;
    const id = await selectedGreeting(chat.store.lib, tab, avatar);
    if (id === null) return null;
    const { greetings } = await chat.store.lib.greetingModel(avatar);
    return greetings.some(g => g.id === id) ? { id } : null;
}

/**
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds
 */
async function touchesFirstMessage(chat, nodeIds) {
    for (const nodeId of nodeIds) {
        if (typeof nodeId !== 'string' || nodeId === '') continue;
        const s = await chat.store.chats.messageOf(chat.tree, nodeId);
        if (s && s.parent === null) return true;
    }
    return false;
}

/**
 * Shapes messages, alternatives and openings for the page: their token counts, and the answer's part with the values
 * of the macros they draw
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {import('../message-counts.js').CountSources} sources
 * @returns {Promise<{ macro_values?: import('../message-macros.js').ScopeValues[] }>}
 */
async function shapeSent(request, chat, sources) {
    const [, values] = await Promise.all([
        countSent(request, chat, sources),
        sentMacroValues(request.user.directories, chatMacroOwner(request, chat, sources.messages), sources),
    ]);
    return values ? { macro_values: values } : {};
}

/**
 * A chat's open answer's values, with those of the macros the page holds for the person (`macro_sources`), in the chat
 * opened
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {Record<string, any>[]} messages the messages opened
 * @param {unknown} sources
 * @param {{ macro_values?: import('../message-macros.js').ScopeValues[] }} shaped
 * @returns {Promise<{ macro_values?: import('../message-macros.js').ScopeValues[] }>}
 */
async function withPersonMacros(request, chat, messages, sources, shaped) {
    const texts = Array.isArray(sources) ? sources.filter(source => typeof source === 'string').slice(0, 1000) : [];
    if (!texts.length) return shaped;
    const person = await scopeMacroValues(request.user.directories, chatMacroOwner(request, chat, messages), [{ sources: texts, speaker: null }]);
    return person.length ? { macro_values: [...(shaped.macro_values ?? []), ...person] } : shaped;
}

/**
 * The draft of where an answer leaves the chat ending, and what became of the drafts the request carried
 * (`keepLeavingDrafts`)
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @returns {Promise<{ draft: import('../chat-drafts.js').WireDraft | undefined, left?: object[] }>}
 */
async function chatEndFields(response, chat) {
    return { draft: await draftWithMacros(response.req, chat, await endDraft(chat)), ...(Array.isArray(response.locals.left) ? { left: response.locals.left } : {}) };
}

/**
 * What the page shows once an edit went to the alternative with its text, from the edited message down
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string | null} parent the edited message's parent; null for a first message
 * @param {{ node_id: string } | { greeting_id: number }} same the alternative it went to
 */
async function loadSameSwipe(request, response, chat, parent, same) {
    const { chats } = chat.store;
    const actor = chat.session.actor();
    chat.session.setHeaders(response, { moved: true });
    const firstMessage = parent === null ? await firstMessageStateForPage(request, chat) : {};
    const loaded = await chats.load({ tree: chat.tree, at: await chats.landingOf(chat.tree, actor), session: actor.session });
    const path = loaded?.messages ?? [];
    const from = parent === null ? 0 : path.findIndex(m => m.node_id === parent) + 1;
    const messages = from > 0 || parent === null ? path.slice(from) : [];
    const shaped = await shapeSent(request, chat, { messages });
    return {
        same,
        messages,
        ...shaped,
        chat_metadata: loaded?.metadata,
        links: await chatLinks(request.user.directories, chat, messages, { metadata: loaded?.metadata }),
        ...await chatEndFields(response, chat),
        ...firstMessage,
    };
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {{ avatar_url?: unknown, group_id?: unknown, chat?: unknown, make_current?: unknown, fresh?: unknown, send_keys?: unknown, with_group?: unknown, with_character?: unknown, parts?: unknown }} body
 * @returns {Promise<{ status: number, body?: object }>}
 */
async function openedChatOf(request, response, body) {
    const chat = await chatOf(request, body);
    if (!chat) return { status: body.group_id || body.avatar_url ? 404 : 400 };
    const { chats } = chat.store;
    const requested = typeof body.chat === 'string' && body.chat !== '' ? chatName(body.chat) : null;
    const fresh = body.fresh === true && !body.group_id;
    /** @type {string | null | undefined} */
    let at = requested === null ? undefined : await chatNamePosition(chat, requested);
    if (at !== undefined && body.make_current === true && requested !== null) {
        await openChatNamed(chat, requested);
        chat.session.setHeaders(response, { moved: true });
    }
    if (at === undefined) at = fresh ? null : await chats.landingOf(chat.tree, chat.session.reader());
    const loaded = at === null ? null : await chats.load({ tree: chat.tree, at, session: chat.session.reader().session });
    const metadata = loaded?.metadata ?? await chats.metadata(chat.tree, null, chat.session.reader().session);
    const tab = chat.session.reader().session ?? sessionHeaderOf(request);
    const ui_views = typeof tab === 'string' && tab !== '' ? await ui.showChat(uiUser(request), tab, { tree: String(chat.tree) }) : [];
    const chatId = await compatChatIdOf(chat);
    const messages = loaded?.messages ?? [];
    const avatar = body.group_id ? null : String(body.avatar_url);
    const shaped = await withPersonMacros(request, chat, messages, body.macro_sources, await shapeSent(request, chat, { messages }));
    /** @type {Promise<Record<string, any> | null> | null} */
    let card = null;
    const wholeCard = () => (card ??= avatar === null ? Promise.resolve(null) : wholeCharacter(request, avatar));
    /** @type {Promise<any> | null} */
    let group = null;
    const wholeGroup = () => (group ??= body.group_id ? groupObjects(request, [String(body.group_id)]).then(([found]) => found ?? null) : Promise.resolve(null));
    const members = body.group_id ? (await wholeGroup())?.members : null;
    const speakers = Array.isArray(members) ? [chat.tree, ...await chat.store.lib.ids(TYPE.character, members.filter(m => typeof m === 'string'))] : [chat.tree];
    const common = {
        ui_views,
        nameStyles: await pageNameStyles(request, CHAT_NAME_STYLES, speakers),
        links: await chatLinks(request.user.directories, chat, messages, { adding: false, metadata }),
        chat: chatId,
        chat_metadata: { ...metadata },
        messages,
        ...shaped,
        stored_sends: await chats.storedSendKeys(chat.tree, body.send_keys),
        parts: await chatOpenParts(request, { avatar, groupId: body.group_id ? String(body.group_id) : null, at: messages.at(-1)?.node_id ?? null, chatId, metadata, card: wholeCard }, body.parts),
    };
    if (body.group_id) {
        const groupId = String(body.group_id);
        const stats = await chat.store.lib.chatStats([chat.tree]);
        return {
            status: 200,
            body: {
                ...common,
                ...await firstMessageStateForPage(request, chat),
                ...await chatEndFields(response, chat),
                chats: (await chatListOf(chat)).map(r => r.file_id),
                date_last_chat: stats.get(chat.tree)?.date_last_chat ?? 0,
                ...(body.with_group === true ? { group: await wholeGroup() } : {}),
                ...await recordLastOpened(request, { character: null, group: groupId }),
            },
        };
    }
    const character = body.with_character === true ? await wholeCard() : null;
    const firstMessageState = await firstMessageStateForPage(request, chat);
    return {
        status: 200,
        body: {
            ...common,
            ...(character ? { character } : {}),
            ...firstMessageState,
            ...await chatEndFields(response, chat),
            greeting_selected: await selectedGreetingOf(chat, String(avatar)),
            ...await recordLastOpened(request, { character: avatar, group: null }),
        },
    };
}

router.post('/open', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const { status, body } = await openedChatOf(request, response, request.body);
        return body ? response.send(body) : response.sendStatus(status);
    } catch (error) {
        console.error('Error opening a chat:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/bookmark', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.sendStatus(404);
        const given = typeof request.body.label === 'string' ? request.body.label.trim() : '';
        const label = given || await suggestedLabel(chat);

        let nodeId = String(request.body.node_id || '');
        if (!nodeId && request.body.first_message) {
            const written = await applyPageWrites(response, chat, { node_id: null, first_message: request.body.first_message, page_metadata: request.body.page_metadata });
            if (!written) return;
            nodeId = storedMessagesOf(response)?.find(s => !('integrity' in s))?.node_id ?? '';
        }
        if (!nodeId) return response.status(400).send({ error: 'node_id is required' });

        const made = await chat.store.chats.createBookmark({ tree: chat.tree, node_id: nodeId, name: label, suggested: given === '' || request.body.unique === true, actor: chat.session.actor() });
        if (!made.ok) return response.status(409).send({ ok: false, reason: made.reason });
        const chats = request.body.group_id ? (await chatListOf(chat)).map(r => r.file_id) : undefined;
        const opened = request.body.open === true
            ? (await openedChatOf(request, response, { avatar_url: request.body.avatar_url, group_id: request.body.group_id, chat: await chat.store.chats.bookmarkChatId(chat.tree, made.bookmark), make_current: true, send_keys: request.body.send_keys, parts: request.body.parts })).body
            : undefined;
        chat.session.setHeaders(response, { moved: !!nodeId });
        return response.send({ ok: true, node_id: nodeId, id: await chat.store.chats.bookmarkChatId(chat.tree, made.bookmark), label: made.name, chats, opened, stored: storedMessagesOf(response) ?? undefined });
    } catch (error) {
        console.error('Error bookmarking a message:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {'Branch #' | 'Bookmark #'} [token]
 */
async function suggestedLabel(chat, token = 'Branch #') {
    const base = (await compatChatIdOf(chat)).replace(new RegExp(` - ${token}\\d+$`), '').replace(new RegExp(`^${token}\\d+ - `), '');
    for (let i = 1; ; i++) {
        const name = `${base} - ${token}${i}`;
        if (!await chat.store.chats.nameTaken(chat.tree, name)) return name;
    }
}

router.post('/bookmark-name', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.sendStatus(404);
        return response.send({ name: await suggestedLabel(chat, 'Bookmark #') });
    } catch (error) {
        console.error('Error suggesting a bookmark name:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 */
async function groupChatOf(request) {
    return request.body.group_id ? chatContext(request, { group: String(request.body.group_id) }) : null;
}

router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        if (!request.body || !request.body.original_file || !request.body.renamed_file) {
            return response.sendStatus(400);
        }
        const oldName = chatName(request.body.original_file);
        const newName = chatName(request.body.renamed_file);
        const chat = request.body.is_group ? await groupChatOf(request) : await chatOf(request, { avatar_url: request.body.avatar_url });
        if (!chat) return response.status(400).send({ error: true });
        const { chats } = chat.store;
        const found = await chats.resolveChatName({ tree: chat.tree, name: oldName, own: ownOf(chat) });
        if (found === null) return response.status(400).send({ error: true });
        const renamed = 'bookmark' in found
            ? await chats.changeBookmark({ tree: chat.tree, bookmark: String(found.bookmark), change: { name: newName } })
            : 'derived' in found
                ? await chats.nameConversation({ tree: chat.tree, name: newName, actor: { ...chat.session.actor(), session: found.session } })
                : await chats.nameSession({ session: found.session, name: newName, actor: chat.session.actor() });
        if (!renamed.ok) return response.status(400).send({ error: true, reason: renamed.reason });
        const id = 'derived' in found || 'bookmark' in found ? newName : found.session;
        return response.send({ ok: true, sanitizedFileName: id, label: newName });
    } catch (error) {
        console.error('Error renaming chat file:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string} name
 * @returns {Promise<boolean>}
 */
async function deleteChatNamed(request, response, chat, name) {
    const { chats } = chat.store;
    const found = await chats.resolveChatName({ tree: chat.tree, name, own: ownOf(chat) });
    if (found === null) return false;
    if ('bookmark' in found) {
        const deleted = await chats.changeBookmark({ tree: chat.tree, bookmark: String(found.bookmark), change: { delete: true } });
        return deleted.ok;
    }
    await chats.deleteSession(found.session);
    if (chat.session.reader().session === found.session) response.setHeader(SESSION_DELETED_HEADER, '1');
    return true;
}

router.post('/delete', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request, { avatar_url: request.body.avatar_url });
        if (!chat || !await deleteChatNamed(request, response, chat, chatName(request.body.chatfile))) {
            return response.sendStatus(400);
        }
        const opened = request.body.open === true
            ? (await openedChatOf(request, response, { avatar_url: request.body.avatar_url, send_keys: request.body.send_keys, parts: request.body.parts })).body
            : undefined;
        return response.send({ ok: true, opened });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/new', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.sendStatus(request.body.group_id || request.body.avatar_url ? 404 : 400);
        const { chats } = chat.store;
        const actor = chat.session.actor();
        const replace = typeof request.body.replace === 'string' && request.body.replace !== '' ? request.body.replace : null;
        /** @type {string[]} */
        const deleted = [];
        if (replace !== null) {
            const found = await chats.resolveChatName({ tree: chat.tree, name: replace, own: ownOf(chat) });
            if (found !== null && 'bookmark' in found && (await chats.changeBookmark({ tree: chat.tree, bookmark: String(found.bookmark), change: { delete: true } })).ok) {
                deleted.push(replace);
            } else if (found !== null && !('bookmark' in found)) {
                deleted.push(replace);
            }
        }
        if (request.body.group_id) {
            await chats.startChat({ tree: chat.tree, actor, group: true });
            chat.session.setHeaders(response, { moved: true });
            const opened = (await openedChatOf(request, response, { group_id: request.body.group_id, send_keys: request.body.send_keys, parts: request.body.parts })).body;
            return response.send({ ok: true, chat_id: await compatChatIdOf(chat), chats: (await chatListOf(chat)).map(r => r.file_id), deleted, opened });
        }
        const firstNodeId = typeof request.body.chat === 'string' && request.body.chat !== '' ? request.body.chat : null;
        const started = await chats.startChat({ tree: chat.tree, actor, node_id: firstNodeId });
        if (!started.ok) return response.status(400).send({ error: started.reason });
        chat.session.setHeaders(response, { moved: true });
        return response.send({ ok: true, deleted, chat: await compatChatIdOf(chat), ...await chatEndFields(response, chat) });
    } catch (error) {
        console.error('Error starting a new chat:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 * @param {string} nodeId
 */
async function chatOfMessage(request, nodeId) {
    const store = await requestStore(request);
    const [id] = await store.chats.messageIds([nodeId]);
    const s = id === null ? undefined : (await store.chats.stored([id])).get(id);
    if (!s) return null;
    const [key] = await store.lib.store.libraryKeys([s.owner]);
    if (!key) return null;
    return chatContext(request, key.type === TYPE.group ? { group: key.key } : { avatar: key.key });
}

router.post('/swipes', async function (request, response) {
    try {
        const nodeId = String(request.body.node_id || '');
        if (!nodeId) {
            return response.status(400).send({ error: 'node_id is required' });
        }
        const offset = Number.isFinite(Number(request.body.offset)) ? Number(request.body.offset) : undefined;
        const limit = Number.isFinite(Number(request.body.limit)) ? Number(request.body.limit) : undefined;
        const chat = await chatOfMessage(request, nodeId);
        const result = chat ? await chat.store.chats.swipes({ node_id: nodeId, offset, limit }) : null;
        if (!chat || !result) {
            return response.status(404).send({ error: 'Node not found' });
        }
        return response.send({ ...result, ...await shapeSent(request, chat, { swipes: result.swipes }) });
    } catch (error) {
        console.error('Error fetching alternatives:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/ancestry', async function (request, response) {
    try {
        const nodeId = String(request.body.node_id || '');
        if (!nodeId) {
            return response.status(400).send({ error: 'node_id is required' });
        }
        const chat = await chatOfMessage(request, nodeId);
        const loaded = chat ? await chat.store.chats.load({ tree: chat.tree, at: nodeId, session: chat.session.reader().session }) : null;
        if (!chat || !loaded) {
            return response.status(404).send({ error: 'Node not found' });
        }
        return response.send({ messages: loaded.messages, ...await shapeSent(request, chat, { messages: loaded.messages }) });
    } catch (error) {
        console.error('Error fetching ancestry:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/draft', validateAvatarUrlMiddleware, async function (request, response) {
    if (baseOf(request.body?.text, request.body?.changes) === null) return response.status(400).send({ error: 'text, and changes that fit it, are required' });
    const kept = await keepDraft(request, request.body);
    if (kept.left === null) return response.status(500).send({ error: true });
    return response.send({ ok: true, ...kept });
});

router.post('/message/edit', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const nodeId = String(request.body.node_id || '');
        if (!nodeId) return response.status(400).send({ error: 'node_id is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const edit = { node_id: nodeId, content: request.body.content, patch: request.body.patch, unset: request.body.unset, finished: request.body.typing !== true && request.body.reply_pending !== true };
        const before = await chat.store.chats.messageOf(chat.tree, nodeId);
        const result = await chat.store.chats.editMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, edits: [edit], actor: chat.session.actor(), writer: chat.writer?.() ?? null });
        const rejected = result.rejected[0];
        if (rejected) return response.status(409).send({ ok: false, ...rejected });
        if (result.sameTextSwipes[0]) {
            const parent = before?.parent == null ? null : (await chat.store.chats.externalIds([before.parent]))[0];
            return response.send({ ok: true, sameSwipe: await loadSameSwipe(request, response, chat, parent, result.sameTextSwipes[0].same) });
        }
        return response.send({ ok: true, message_counts: await storedMessageCounts(request, chat, [nodeId]), macro_values: await storedMessageMacros(request, chat, [nodeId]), authorship: await storedAuthorship(chat, [nodeId]), links: await storedChatLinks(request.user.directories, chat, [nodeId]), ...(result.first_message_edit ? { first_message_edit: result.first_message_edit } : {}) });
    } catch (error) {
        console.error('Error editing message:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/edit-batch', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const edits = Array.isArray(request.body.edits) ? request.body.edits : null;
        if (!edits) return response.status(400).send({ error: 'edits is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const result = await chat.store.chats.editMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, edits, actor: chat.session.actor(), writer: chat.writer?.() ?? null });
        const ok = result.rejected.length === 0;
        const rejectedIds = new Set(result.rejected.map(r => r.node_id));
        const edited = edits.map(e => e?.node_id).filter(id => !rejectedIds.has(id));
        const counts = await storedMessageCounts(request, chat, edited);
        return response.status(ok ? 200 : 409).send({ ...result, ok, message_counts: counts, macro_values: await storedMessageMacros(request, chat, edited), authorship: await storedAuthorship(chat, edited), links: await storedChatLinks(request.user.directories, chat, edited) });
    } catch (error) {
        console.error('Error editing messages:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/append', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const after = String(request.body.after_node_id || '');
        if (!after && !request.body.first_message) return response.status(400).send({ error: 'after_node_id or first_message is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        if (!after) {
            const messages = Array.isArray(request.body.messages) ? request.body.messages : [];
            const sendKeys = Array.isArray(request.body.send_keys) ? request.body.send_keys : [];
            const written = await applyPageWrites(response, chat, {
                node_id: null, first_message: request.body.first_message, page_metadata: request.body.page_metadata,
                page_messages: messages.length ? { refs: messages.map((_, i) => (typeof sendKeys[i] === 'string' ? sendKeys[i] : '')), messages } : undefined,
            });
            if (!written) return;
            chat.session.setHeaders(response, { moved: true });
            return response.send({ ok: true, node_ids: written.pushedIds, stored: storedMessagesOf(response) ?? undefined, ...await chatEndFields(response, chat), message_counts: await storedMessageCounts(request, chat, written.pushedIds), macro_values: await storedMessageMacros(request, chat, written.pushedIds), authorship: await storedAuthorship(chat, written.pushedIds), links: await storedChatLinks(request.user.directories, chat, written.pushedIds), ...await firstMessageStateForPage(request, chat) });
        }
        const contents = (Array.isArray(request.body.messages) ? request.body.messages : []).map(storedForm);
        if (request.body.typed === true && contents.length === 1) {
            const same = await chat.store.chats.showSameSwipe({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, content: contents[0], typing: false, actor: chat.session.actor() });
            if (same !== null) return response.send({ ok: true, sameSwipe: await loadSameSwipe(request, response, chat, after, same) });
        }
        const sendKeys = Array.isArray(request.body.send_keys) ? request.body.send_keys : [];
        const result = await chat.store.chats.appendMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, contents, sendKeys, actor: chat.session.actor(), draftSent: chat.draftSent ?? null, writer: chat.writer?.() ?? null });
        chat.session.setHeaders(response, { moved: result.ok });
        return response.status(result.ok ? 200 : 409).send({ ...result, draft: result.ok ? await draftWithMacros(request, chat, await endDraft(chat)) : undefined, message_counts: result.ok ? await storedMessageCounts(request, chat, result.node_ids) : undefined, macro_values: result.ok ? await storedMessageMacros(request, chat, result.node_ids) : undefined, authorship: result.ok ? await storedAuthorship(chat, result.node_ids) : undefined, links: result.ok ? await storedChatLinks(request.user.directories, chat, result.node_ids) : undefined });
    } catch (error) {
        console.error('Error appending messages:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/first-message/state', validateAvatarUrlMiddleware, async (request, response) => {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.status(404).send({ error: 'unknown chat' });
        return response.send(await firstMessageStateForPage(request, chat));
    } catch (error) {
        console.error('Error refreshing openings:', error);
        return response.sendStatus(500);
    }
});

router.post('/first-message/swipes', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const offset = Number.isFinite(Number(request.body.offset)) ? Number(request.body.offset) : undefined;
        const limit = Number.isFinite(Number(request.body.limit)) ? Number(request.body.limit) : undefined;
        const chat = await chatOf(request);
        if (!chat) return response.status(404).send({ error: 'unknown chat' });
        const firstMessageSwipes = await chat.store.chats.firstMessageSwipes({ tree: chat.tree, actor: chat.session.reader(), range: { offset, limit } });
        return response.send({ ...firstMessageSwipes, ...await shapeSent(request, chat, { swipes: firstMessageSwipes.swipes }) });
    } catch (error) {
        console.error('Error listing openings:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * The chat's opening becomes a card greeting it offers: `greeting_avatar`'s (the chat's character's when absent)
 * greeting `greeting_id`, refused unless its text still hashes to `expected_hash`. A refusal's `reason`: 'unknown chat';
 * 'not in this chat', the character is not the chat's or one of its group's members; 'no such greeting', the card has
 * no such greeting; 'the greeting changed', its text is not the one the page showed.
 */
router.post('/first-message/choose', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = String(request.body.greeting_avatar || request.body.avatar_url || '');
        if (!avatar) return response.status(400).send({ error: 'greeting_avatar or avatar_url is required' });
        const { greeting_id: id, expected_hash: expectedHash } = request.body;
        if (!Number.isInteger(id) || id < 0) return response.status(400).send({ error: 'greeting_id must be a non-negative integer' });
        if (!Number.isFinite(expectedHash)) return response.status(400).send({ error: 'expected_hash is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const [character] = await chat.store.lib.ids(TYPE.character, [avatar]);
        if (character === null || !await opensChat(chat, avatar)) return response.status(409).send({ ok: false, reason: 'not in this chat' });
        const card = await chat.store.chats.cardGreetings(chat.tree);
        const k = ChatEngine.greetingAt(card, { card: character, id });
        if (k < 0) return response.status(409).send({ ok: false, reason: 'no such greeting' });
        if (hashGreetingText(card.greetings[k].mes) !== expectedHash) return response.status(409).send({ ok: false, reason: 'the greeting changed' });
        await chat.store.chats.chooseCardGreeting({ tree: chat.tree, greeting: { card: character, id }, epoch: card.epochs[k], actor: chat.session.actor() });
        chat.session.setHeaders(response, { moved: true });
        const firstMessageState = await firstMessageStateForPage(request, chat);
        return response.send({ ok: true, ...firstMessageState, ...await chatEndFields(response, chat) });
    } catch (error) {
        console.error('Error recording the chosen opening:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * The chat's opening becomes `avatar_url`'s card greeting `greeting_id`, refused unless its text still hashes to
 * `expected_hash`: in that character's chat, or in the group `group_id`'s when given (one of its members).
 */
router.post('/first-message/use-greeting', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const avatar = String(request.body.avatar_url || '');
        if (!avatar) return response.status(400).send({ error: 'avatar_url is required' });
        const groupId = typeof request.body.group_id === 'string' && request.body.group_id !== '' ? request.body.group_id : null;
        const { greeting_id: id, expected_hash: expectedHash } = request.body;
        if (!Number.isInteger(id) || id < 0) return response.status(400).send({ error: 'greeting_id must be a non-negative integer' });
        const owner = groupId === null ? { avatar_url: avatar } : { group_id: groupId };
        const chat = await chatOf(request, owner);
        if (!chat) return response.status(404).send({ error: 'unknown chat' });
        const { greetings } = await chat.store.lib.greetingModel(avatar);
        const greeting = greetings.find(g => g.id === id);
        if (!greeting || hashGreetingText(greeting.text) !== expectedHash) return response.status(409).send({ ok: false, reason: 'the greeting changed' });
        const [character] = await chat.store.lib.ids(TYPE.character, [avatar]);
        if (character === null) return response.status(409).send({ ok: false, reason: 'no such greeting' });
        const used = await chat.store.chats.useCardGreeting({ tree: chat.tree, greeting: { card: character, id }, actor: chat.session.actor() });
        if (!used.ok) return response.status(409).send(used);
        chat.session.setHeaders(response, { moved: true });
        const { body } = await openedChatOf(request, response, { ...owner, send_keys: request.body.send_keys, parts: request.body.parts });
        return response.send({ ok: true, opened: body });
    } catch (error) {
        console.error('Error using a greeting in the chat:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/swipe', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const firstMessage = request.body.first_message === true;
        const sibling = String(request.body.sibling_node_id || '');
        if (!sibling && !firstMessage) return response.status(400).send({ error: 'sibling_node_id or first_message is required' });
        const given = request.body.contents ?? request.body.content;
        if (!given) return response.status(400).send({ error: 'content or contents is required' });
        const contents = (Array.isArray(given) ? given : [given]).map(storedForm);
        const insertAt = insertPositionOf(request.body.insertAt);
        if (insertAt === null) return response.status(400).send({ error: 'insertAt is { last: true }, { first: true } or { after: <node id> }' });
        const chat = await chatOf(request);
        const s = chat && !firstMessage ? await chat.store.chats.messageOf(chat.tree, sibling) : null;
        if (!chat || (!firstMessage && !s)) return response.status(409).send({ ok: false, reason: 'unknown node' });
        const { chats } = chat.store;
        const actor = { user: chat.session.actor().user };
        if (request.body.typed === true && contents.length === 1) {
            const after = firstMessage || s?.parent == null ? null : (await chats.externalIds([s.parent]))[0];
            const same = await chats.showSameSwipe({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, content: contents[0], typing: false, actor: chat.session.actor() });
            if (same !== null) return response.send({ ok: true, sameSwipe: await loadSameSwipe(request, response, chat, after, same) });
        }
        try {
            if (firstMessage || s?.parent === null) {
                const added = await chats.addFirstMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, contents, insertAt, actor, writer: chat.writer?.() ?? null });
                return response.send({ ...added, ...await firstMessageStateForPage(request, chat) });
            }
            const [parent] = await chats.externalIds([(s?.parent)]);
            const nodeIds = [];
            /** @type {import('../chat-engine.js').InsertPosition} */
            let next = insertAt;
            for (const content of contents) {
                const added = await chats.appendMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after: parent, contents: [content], insertAt: next, actor, writer: chat.writer?.() ?? null });
                if (!added.ok) return response.status(409).send(added);
                nodeIds.push(added.node_ids[0]);
                if (!('last' in next)) next = { after: added.node_ids[0] };
            }
            return response.send({ ok: true, node_ids: nodeIds, message_counts: await storedMessageCounts(request, chat, nodeIds), macro_values: await storedMessageMacros(request, chat, nodeIds), authorship: await storedAuthorship(chat, nodeIds), links: await storedChatLinks(request.user.directories, chat, nodeIds) });
        } catch (error) {
            if (error instanceof PlaceError) return response.status(409).send({ ok: false, reason: error.message });
            throw error;
        }
    } catch (error) {
        console.error('Error adding alternative:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/graft', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const after = String(request.body.after_node_id || '');
        if (!after) return response.status(400).send({ error: 'after_node_id is required' });
        const before = String(request.body.before_node_id || '');
        if (!before) return response.status(400).send({ error: 'before_node_id is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const result = await chat.store.chats.graftMessage({
            tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, before, content: storedForm(request.body.content),
            sendKey: typeof request.body.send_key === 'string' ? request.body.send_key : null, actor: chat.session.actor(), writer: chat.writer?.() ?? null,
        });
        chat.session.setHeaders(response, { moved: result.ok });
        return response.status(result.ok ? 200 : 409).send({ ...result, message_counts: result.ok ? await storedMessageCounts(request, chat, [result.node_id]) : undefined, macro_values: result.ok ? await storedMessageMacros(request, chat, [result.node_id]) : undefined, authorship: result.ok ? await storedAuthorship(chat, [result.node_id]) : undefined, links: result.ok ? await storedChatLinks(request.user.directories, chat, [result.node_id]) : undefined });
    } catch (error) {
        console.error('Error grafting message:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/cut', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const first = String(request.body.first_node_id || '');
        if (!first) return response.status(400).send({ error: 'first_node_id is required' });
        const last = String(request.body.last_node_id || first);
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const preview = request.body.preview === true;
        const result = await chat.store.chats.cutFromPath({ tree: chat.tree, first, last, actor: chat.session.actor(), preview, confirm: request.body.confirm });
        chat.session.setHeaders(response, { moved: result.ok && !preview });
        return response.status(result.ok ? 200 : 409).send(result.ok && !preview ? { ...result, ...await chatEndFields(response, chat) } : result);
    } catch (error) {
        console.error('Error cutting messages:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/swipe/delete', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const node = String(request.body.node_id || '');
        if (!node) return response.status(400).send({ error: 'node_id is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const result = await chat.store.chats.deleteSubtree({
            tree: chat.tree, node_id: node, actor: chat.session.actor(),
            preview: request.body.preview === true, confirm: request.body.confirm,
        });
        return response.status(result.ok ? 200 : 409).send(result.ok && request.body.preview !== true ? { ...result, ...await chatEndFields(response, chat) } : result);
    } catch (error) {
        console.error('Error deleting alternative:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/select', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const named = String(request.body.node_id || '');
        const chat = named ? await chatOfMessage(request, named) : await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: named ? 'unknown node' : 'unknown chat' });
        let child = String(request.body.node_id || '');
        const firstMessages = request.body.first_message?.messages;
        if (!child && Array.isArray(firstMessages) && firstMessages.length === 1) {
            const typing = request.body.typing === true;
            const same = await chat.store.chats.showSameSwipe({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after: null, content: storedForm(firstMessages[0]), typing, actor: chat.session.actor() });
            if (same !== null && typing) return response.status(409).send({ ok: false, reason: 'an alternative with this text already exists', same });
            if (same !== null) return response.send({ ok: true, sameSwipe: await loadSameSwipe(request, response, chat, null, same) });
        }
        if (!child && request.body.first_message) {
            const written = await applyPageWrites(response, chat, { node_id: null, first_message: request.body.first_message, page_metadata: request.body.page_metadata });
            if (!written) return;
            child = storedMessagesOf(response)?.find(s => !('integrity' in s))?.node_id ?? '';
        }
        if (!child) return response.status(400).send({ error: 'node_id is required' });
        const { chats } = chat.store;
        const actor = chat.session.actor();
        if (!await chats.select({ tree: chat.tree, node_id: child, actor })) {
            return response.status(409).send({ ok: false, reason: 'unknown node' });
        }
        chat.session.setHeaders(response, { moved: true });
        const loaded = await chats.load({ tree: chat.tree, at: await chats.landingOf(chat.tree, actor), session: actor.session });
        const messages = loaded?.messages ?? [];
        const at = messages.findIndex(m => m.node_id === child);
        const sent = at === -1 ? [] : request.body.with_ancestry ? messages : messages.slice(at + 1);
        const shaped = await shapeSent(request, chat, { messages: sent });
        return response.send({
            ok: true,
            ...shaped,
            messages: at === -1 ? [] : messages.slice(at + 1),
            ancestry: request.body.with_ancestry ? (at === -1 ? [] : messages.slice(0, at + 1)) : undefined,
            chat_metadata: loaded?.metadata,
            links: at === -1 ? undefined : await chatLinks(request.user.directories, chat, request.body.with_ancestry ? messages : messages.slice(at), { metadata: loaded?.metadata, adding: !request.body.with_ancestry }),
            stored: storedMessagesOf(response) ?? undefined,
            ...await chatEndFields(response, chat),
            ...(await touchesFirstMessage(chat, [child]) ? await firstMessageStateForPage(request, chat) : {}),
        });
    } catch (error) {
        console.error('Error selecting alternative:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/metadata', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.status(404).send({ ok: false, reason: 'unknown chat' });
        const { chats } = chat.store;
        const actor = chat.session.actor();
        const at = await chats.landingOf(chat.tree, actor);
        const body = request.body;
        const set = body.set && typeof body.set === 'object' && !Array.isArray(body.set) ? body.set : {};
        const unset = Array.isArray(body.unset) ? body.unset : [];
        const variables = body.variables && typeof body.variables === 'object' && !Array.isArray(body.variables) ? body.variables : undefined;
        const merged = await chats.mergeMetadata({ tree: chat.tree, at, set, unset, variables, actor });
        chat.session.setHeaders(response);
        if (!merged.ok) {
            const there = await chats.stateAt({ tree: chat.tree, at, session: actor.session });
            return response.status(409).send({ ok: false, reason: merged.reason, state: there && 'state' in there ? there.state : {} });
        }
        const noteChanged = Object.hasOwn(set, metadata_keys.prompt) || unset.includes(metadata_keys.prompt);
        const counts = noteChanged
            ? await textTokenCounts(request.user.directories, settingsContextOf({ avatar: body.avatar_url ?? null, groupId: body.group_id ?? null }), { chatNote: String(set[metadata_keys.prompt] ?? '') }).catch((error) => {
                console.error('Could not count the author\'s note:', error);
                return null;
            })
            : null;
        return response.send({ ok: true, ...(counts ? { text_token_counts: counts } : {}) });
    } catch (error) {
        console.error('Error saving chat metadata:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body.file || (!request.body.avatar_url && request.body.is_group === false)) {
        return response.sendStatus(400);
    }
    const name = chatName(request.body.file);
    const exportfilename = request.body.exportfilename;
    try {
        const chat = request.body.is_group ? await groupChatOf(request) : await chatOf(request, { avatar_url: request.body.avatar_url });
        const at = chat ? await chatNamePosition(chat, name) : undefined;
        const loaded = chat && at !== undefined ? await chat.store.chats.load({ tree: chat.tree, at, full: true }) : null;
        if (!loaded) {
            return response.status(404).json({ message: `Could not find chat to export: ${name}.` });
        }
        if (request.body.format === 'jsonl') {
            const header = { chat_metadata: loaded.metadata, user_name: 'unused', character_name: 'unused' };
            const jsonl = [header, ...loaded.messages].map(m => {
                const clean = /** @type {Record<string, unknown>} */ ({ ...m });
                delete clean.node_id;
                delete clean.force_avatar_url;
                delete clean.force_avatar_url_still;
                return JSON.stringify(clean);
            }).join('\n');
            return response.status(200).json({ message: `Chat saved to ${exportfilename}`, result: jsonl });
        }
        let buffer = '';
        for (const msg of loaded.messages) {
            if (msg.is_system === true) continue;
            if (msg.mes != null && msg.mes !== '') {
                buffer += `${msg.name}: ${String(msg.mes).replace(/\r?\n/g, '\n')}\n\n`;
            }
        }
        return response.status(200).json({ message: `Chat saved to ${exportfilename}`, result: buffer });
    } catch (err) {
        console.error('Chat export failed:', err);
        return response.sendStatus(400);
    }
});

/**
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string} chatText
 * @param {string} name
 * @returns {Promise<string | null>}
 */
async function importChatText(request, chat, chatText, name) {
    const lines = chatText.split('\n').map(line => tryParse(line)).filter(x => x);
    const header = lines.length && !('mes' in lines[0]) ? lines.shift() : null;
    const messages = splitImportedReasoning(lines, readReasoningFormat(request.user.directories, { avatar: chat.avatar, groupId: chat.groupId }));
    const imported = await chat.store.chats.importChat({
        tree: chat.tree, treeSpeaker: chat.treeSpeaker, name, messages, metadata: header?.chat_metadata, actor: chat.session.actor(),
    });
    return imported.ok ? chat.store.chats.bookmarkChatId(chat.tree, /** @type {bigint} */ (imported.bookmark)) : null;
}

router.post('/group/import', async function (request, response) {
    const filedata = request.file;
    if (!filedata) return response.sendStatus(400);
    const pathToUpload = path.join(filedata.destination, filedata.filename);
    try {
        const chat = request.body?.group_id ? await chatContext(request, { group: String(request.body.group_id) }) : null;
        if (!chat) {
            console.error('Group chat import failed: no group was named (group_id).');
            return response.send({ error: true });
        }
        const name = await importChatText(request, chat, fs.readFileSync(pathToUpload, 'utf8'), humanizedDateTime());
        if (name === null) {
            console.error('Group chat import failed: the chat could not be stored.');
            return response.send({ error: true });
        }
        return response.send({ res: name });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    } finally {
        if (fs.existsSync(pathToUpload)) fs.unlinkSync(pathToUpload);
    }
});

router.post('/import', validateAvatarUrlMiddleware, async function (request, response) {
    if (!request.body) return response.sendStatus(400);
    if (!request.file) return response.sendStatus(400);

    const format = request.body.file_type;
    const characterName = sanitize(request.body.character_name) || 'Character';
    const userName = sanitize(request.body.user_name) || 'User';
    /** @type {string[]} */
    const fileNames = [];
    /** @type {string[]} */
    const notSaved = [];
    const pathToUpload = path.join(request.file.destination, request.file.filename);

    try {
        const chat = await chatOf(request, { avatar_url: request.body.avatar_url });
        if (!chat) return response.send({ error: true });
        const data = fs.readFileSync(pathToUpload, 'utf8');
        const store = async (/** @type {string} */ chatText) => {
            const fileName = `${characterName} - ${humanizedDateTime()} imported`;
            const name = await importChatText(request, chat, chatText, fileName);
            if (name === null) notSaved.push(`${fileName}.jsonl`);
            else fileNames.push(`${name}.jsonl`);
        };

        if (format === 'json') {
            const jsonData = JSON.parse(data);
            /** @type {(userName: string, characterName: string, jsonData: any) => string|string[]} */
            let importFunc;
            if (jsonData.savedsettings !== undefined) { // Kobold Lite format
                importFunc = importKoboldLiteChat;
            } else if (jsonData.histories !== undefined) { // CAI Tools format
                importFunc = importCAIChat;
            } else if (Array.isArray(jsonData.data_visible)) { // oobabooga's format
                importFunc = importOobaChat;
            } else if (Array.isArray(jsonData.messages)) { // Agnai's format
                importFunc = importAgnaiChat;
            } else if (jsonData.type === 'risuChat') { // RisuAI format
                importFunc = importRisuChat;
            } else { // Unknown format
                console.error('Incorrect chat format .json');
                return response.send({ error: true });
            }
            const imported = importFunc(userName, characterName, jsonData);
            for (const c of Array.isArray(imported) ? imported : [imported]) await store(c);
        } else if (format === 'jsonl') {
            const lines = data.split('\n');
            const header = JSON.parse(lines[0]);
            if (!(header.user_name !== undefined || header.name !== undefined || header.chat_metadata !== undefined)) {
                console.error('Incorrect chat format .jsonl');
                return response.send({ error: true });
            }
            let flattenedChat = data;
            try {
                flattenedChat = flattenChubChat(userName, characterName, lines);
            } catch (error) {
                console.warn('Failed to flatten Chub Chat data: ', error);
            }
            await store(flattenedChat);
        } else {
            return response.send({ error: true });
        }
        return notSaved.length
            ? response.send({ error: true, message: `These chats could not be saved: ${notSaved.join(', ')}`, not_saved: notSaved, fileNames })
            : response.send({ res: true, fileNames });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    } finally {
        if (fs.existsSync(pathToUpload)) fs.unlinkSync(pathToUpload);
    }
});

router.post('/group/delete', async (request, response) => {
    try {
        if (!request.body || !request.body.id) {
            return response.sendStatus(400);
        }
        const name = chatName(request.body.id);
        const chat = await groupChatOf(request);
        if (!chat || !await deleteChatNamed(request, response, chat, name)) {
            console.error('The group chat was not deleted.');
            return response.sendStatus(400);
        }
        return response.send({ ok: true, chats: (await chatListOf(chat)).map(r => r.file_id), chat_id: await compatChatIdOf(chat) });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

/**
 * @param {any[]} chatData
 */
function assignMissingGenIds(chatData) {
    const baseId = Date.now();
    for (let index = 1; index < chatData.length; index++) {
        const message = chatData[index];
        if (!message || typeof message !== 'object' || message.is_user === true || message.is_system === true || message.node_id != null) {
            continue;
        }
        if (message.extra && typeof message.extra === 'object' && message.extra.gen_id !== undefined) {
            continue;
        }
        if (!message.extra || typeof message.extra !== 'object') {
            message.extra = {};
        }
        message.extra.gen_id = baseId + index;
    }
}

router.post('/group/save', async function (request, response) {
    try {
        if (!request.body || !request.body.id) {
            return response.sendStatus(400);
        }
        const chatData = request.body.chat;
        if (!Array.isArray(chatData)) {
            return response.status(400).send({ error: 'The request\'s body.chat is not an array.' });
        }
        assignMissingGenIds(chatData);
        const name = chatName(request.body.id);
        const chat = await groupChatOf(request);
        if (!chat) {
            console.error(`Refusing to save group chat "${name}": no group claims it.`);
            return response.status(400).send({ error: 'unknown_group' });
        }
        const { status, body } = await saveCompatChat(request, response, chat, name, chatData);
        const { file_name: chatId, ...rest } = /** @type {any} */ (body);
        return response.status(status).send(chatId === undefined ? rest : { ...rest, chat_id: chatId });
    } catch (error) {
        console.error(error);
        return response.status(500).send({ error: 'An error has occurred, see the console logs for more information.' });
    }
});

const SEARCH_PAGE_MAX = 500;

router.post('/search', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const { query, avatar_url, group_id } = request.body;
        if (!avatar_url && !group_id) return response.send([]);
        const limit = request.body.limit;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_PAGE_MAX)) {
            return response.status(400).send({ error: `limit must be an integer from 1 to ${SEARCH_PAGE_MAX}` });
        }
        const chat = await chatOf(request);
        if (!chat) return response.send(limit === undefined ? [] : { results: [], cursor: null, exact: true });
        /**
         * @param {Record<string, any>} r
         * @param {string} id
         */
        const row = (r, id) => {
            return {
                node_id: r.at,
                file_name: id,
                label: r.name ?? null,
                ...(typeof r.bookmark === 'string' ? { thing: `bookmark-${r.bookmark}` } : {}),
                file_size: null,
                message_count: r.message_count,
                last_mes: r.last_activity ?? '',
                preview_message: getPreviewMessage(r.last_mes ?? undefined),
            };
        };
        const rowsOf = async (/** @type {Record<string, any>[]} */ rows) => {
            const ids = await chat.store.chats.chatIdsOf(chat.tree, rows);
            return rows.map((r, i) => row(r, ids[i]));
        };
        const search = typeof query === 'string' ? query : '';
        const session = chat.session.reader().session ?? undefined;
        if (limit !== undefined) {
            const after = typeof request.body.cursor === 'string' && /^\d+:\d+$/.test(request.body.cursor) ? request.body.cursor : undefined;
            const scanCursor = typeof request.body.scan_cursor === 'string' && /^m\d+$/.test(request.body.scan_cursor) ? request.body.scan_cursor : undefined;
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, session, after, limit, scanCursor });
            const results = await rowsOf(page.rows);
            const nameStyles = await pageNameStyles(request, CHATS_NAME_STYLES, results.map(r => r.thing), { adding: after !== undefined || scanCursor !== undefined });
            return response.send({ results, nameStyles, cursor: page.more && page.next !== undefined ? page.next : null, scan_cursor: page.scanCursor ?? null, exact: page.exact });
        }
        const results = [];
        const seen = new Set();
        const add = async (/** @type {any[]} */ rows) => {
            for (const r of await rowsOf(rows)) {
                if (!seen.has(r.file_name)) {
                    seen.add(r.file_name);
                    results.push(r);
                }
            }
        };
        /** @type {string | undefined} */
        let after;
        /** @type {string | undefined} */
        let scanCursor;
        for (;;) {
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, session, after, limit: SEARCH_PAGE_MAX });
            await add(page.rows);
            scanCursor ??= page.scanCursor;
            if (!page.more || page.next === undefined) break;
            after = page.next;
        }
        while (scanCursor !== undefined) {
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, session, limit: SEARCH_PAGE_MAX, scanCursor });
            await add(page.rows);
            scanCursor = page.scanCursor;
        }
        return response.send(results);
    } catch (error) {
        console.error('Chat search error:', error);
        return response.status(500).json({ error: 'Search failed' });
    }
});

const RECENT_MAX = 1000;

const FORK_SESSION_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

router.post('/session/fork', async function (request, response) {
    try {
        const { from, length, cursor, chats: tabChats } = request.body ?? {};
        const count = (/** @type {unknown} */ n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;
        if (typeof from !== 'string' || !FORK_SESSION_KEY.test(from) || !count(length) || !count(cursor) || (length > 0) !== (cursor > 0) || cursor > length || !Array.isArray(tabChats)) {
            return response.status(400).send({ error: 'invalid fork' });
        }
        const store = await requestStore(request);
        const owners = tabChats.map(c => (typeof c?.tree?.avatar === 'string' ? { avatar: c.tree.avatar } : typeof c?.tree?.group === 'string' ? { group: c.tree.group } : null));
        const trees = await store.people.trees(owners.map(o => o ?? {}));
        const chats = [];
        for (let i = 0; i < tabChats.length; i++) {
            const bookmark = tabChats[i]?.bookmark;
            if (trees[i] === null || typeof bookmark !== 'string') continue;
            chats.push({ tree: trees[i], bookmark });
        }
        const forked = await store.chats.forkSession({ from, length, cursor, chats, user: request.user.profile.handle });
        if (!forked.ok) return response.status(404).send({ error: forked.reason });
        return response.send({ session: forked.session });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/recent', async function (request, response) {
    try {
        const paged = request.body.paged === true;
        const before = typeof request.body.before === 'string' && /^\d+$/.test(request.body.before) ? BigInt(request.body.before) : undefined;
        /** @type {{ file_name?: string, avatar?: string, group?: string }[]} */
        const pinnedChats = Array.isArray(request.body.pinned) && before === undefined ? request.body.pinned : [];
        const max = Math.min(RECENT_MAX, Math.max(0, parseInt(request.body.max ?? RECENT_MAX) || 0));
        const withMetadata = !!request.body.metadata;
        const store = await requestStore(request);
        const { chats } = store;

        const ownerOf = async (/** @type {bigint} */ tree) => {
            const [key] = await store.lib.store.libraryKeys([tree]);
            if (!key) return null;
            return key.type === TYPE.group ? { group: key.key } : { avatar: key.key };
        };
        const info = (/** @type {Record<string, any>} */ r, /** @type {{ avatar?: string, group?: string }} */ owner, /** @type {string} */ id) => ({
            node_id: r.at,
            file_name: `${id}.jsonl`,
            label: r.name ?? null,
            ...(r.tree !== undefined ? { thing: String(r.tree) } : {}),
            ...(typeof r.bookmark === 'string' ? { label_thing: `bookmark-${r.bookmark}` } : {}),
            ...owner,
            file_size: 0,
            chat_items: r.message_count,
            mes: r.last_mes || '[No messages]',
            last_mes: r.last_activity,
            chat_metadata: withMetadata ? r.chat_metadata : undefined,
        });

        const pinned = [];
        for (const pin of pinnedChats) {
            const owner = typeof pin.group === 'string' && pin.group !== '' ? { group: pin.group } : typeof pin.avatar === 'string' && pin.avatar !== '' ? { avatar: pin.avatar } : null;
            if (!owner || typeof pin.file_name !== 'string') continue;
            const chat = await chatContext(request, owner);
            if (!chat) continue;
            const found = await chat.store.chats.resolveChatName({ tree: chat.tree, name: chatName(pin.file_name) });
            if (!found) continue;
            const id = 'bookmark' in found ? await chat.store.chats.bookmarkChatId(chat.tree, found.bookmark) : await chat.store.chats.conversationName(found.session, found.session, chat.tree);
            const row = (await chatListOf(chat, { withMetadata })).find(r => r.file_id === id);
            if (row) pinned.push(info(row, owner, row.file_id));
        }
        const recent = await chats.recentConversations({ limit: max, withMetadata, ...(before === undefined ? {} : { before }) });
        const rows = [];
        for (const r of recent.rows) {
            const owner = await ownerOf(r.tree);
            if (!owner) continue;
            if (pinned.some(p => p.file_name === `${r.id}.jsonl` && (p.group ?? p.avatar) === (owner.group ?? owner.avatar))) continue;
            rows.push(info(r, owner, r.id));
        }
        if (paged) {
            const last = recent.rows.length ? recent.rows[recent.rows.length - 1] : null;
            const recentChats = [...pinned, ...rows];
            const nameStyles = await pageNameStyles(request, RECENT_NAME_STYLES, recentChats.flatMap(c => [c.thing, c.label_thing]), { adding: before !== undefined });
            return response.send({ chats: recentChats, nameStyles, next: recent.more && last !== null ? String(last.position) : null });
        }
        return response.send([...pinned, ...rows]);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
