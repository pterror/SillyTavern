import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';

import validateAvatarUrlMiddleware, { forbiddenRegExp } from '../middleware/validateFileName.js';
import { tryParse } from '../util.js';
import { triggerAutoSave } from './settings.js';
import { readAllSettings } from '../settings-store.js';
import { readSettingsFor, settingsContextOf, stateSettingFor } from '../settings-reads.js';
import { chatTexts, textCounts } from '../text-token-counts.js';
import { selectedGreeting } from '../tab-views.js';
import { startTab } from '../tab-start.js';
import { hashGreetingText } from '../greeting-ops.js';
import { applyPageWrites } from '../page-writes.js';
import { storedMessagesOf } from '../stored-messages.js';
import { chatLinks, storedChatLinks } from '../chat-links.js';
import { requestStore } from '../user-stores.js';
import { chatContext } from '../chat-request.js';
import { groupObjects } from './groups.js';
import { wholeCharacter } from './characters.js';
import { chatOpenParts } from '../chat-open-parts.js';
import { countedFirstMessageState, countSent, storedMessageCounts } from '../message-count-service.js';
import { chatMacroOwner, draftWithMacros, scopeMacroValues, sentMacroValues, storedMessageMacros } from '../message-macros.js';
import { storedAuthorship } from '../message-authorship.js';
import { deviceHeaderOf, requireSessionHeader, sessionHeaderOf } from '../request-session.js';
import { pageNameStyles, ui, uiUser } from '../ui-wiring.js';
import { CHATS_NAME_STYLES, CHAT_NAME_STYLES, RECENT_NAME_STYLES } from '../../public/scripts/name-scopes.js';
import { pageSettingsHash } from '../settings-hash.js';
import { PlaceError, insertPositionOf, storedForm } from '../chat-engine.js';
import { TYPE } from '../library-engine.js';
import { draftOwnerOf, endDraft } from '../chat-drafts.js';
import { baseOf } from '../draft-merge.js';
import { readReasoningFormat, splitImportedReasoning } from '../reply-reasoning.js';
import { CHAT_INJECTIONS_KEY, injectionOf, shownInjection, storedInjections } from '../chat-injections.js';
import { characterMessage, characterNamed, commentMessage, narratorMessage } from '../messages-as.js';
import { SETTABLE_TIMED_EFFECTS, TIMED_EFFECTS_KEY, scannedMessageCount, timedEffectKey, timedEffectOf, withTimedEffect } from '../chat-timed-effects.js';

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
    const tempStart = performance.now(); // TEMP-TIMING
    const left = [];
    for (const draft of leaving) {
        const kept = await keepDraft(request, draft);
        const named = draft && typeof draft === 'object' ? draft : {};
        const chat = typeof named.group_id === 'string' ? { group_id: named.group_id } : typeof named.avatar_url === 'string' ? { avatar_url: named.avatar_url } : {};
        left.push({ ...chat, owner: named.owner, sent: named.text, ...(typeof named.tab === 'string' ? { tab: named.tab } : {}), ...(typeof named.change === 'string' ? { change: named.change } : {}), ...kept });
    }
    response.locals.left = left;
    response.locals.tempTiming = [{ name: 'mw_drafts', dur: performance.now() - tempStart }]; // TEMP-TIMING
    next();
});

/**
 * @param {import('express').Request} request
 * @param {{ avatar_url?: unknown, group_id?: unknown }} [body]
 */
/** // TEMP-TIMING
 * @template T
 * @param {{ name: string, dur: number, desc?: string }[] | undefined} timing
 * @param {string} name
 * @param {() => Promise<T> | T} step
 * @returns {Promise<T>}
 */ // TEMP-TIMING
async function timed(timing, name, step) { // TEMP-TIMING
    if (!timing) return step(); // TEMP-TIMING
    const start = performance.now(); // TEMP-TIMING
    try { return await step(); } finally { timing.push({ name, dur: performance.now() - start }); } // TEMP-TIMING
} // TEMP-TIMING

function chatOf(request, body = request.body ?? {}) {
    return chatContext(request, { avatar: body.avatar_url, group: body.group_id });
}

/**
 * @param {import('express').Request} request
 * @param {{ character: string|null, group: string|null }} opened
 * @returns {Promise<{ active_character: string|null, active_group: string|null, settings_hash?: number }>}
 */
async function recordLastOpened(request, opened) {
    const directories = request.user.directories;
    const stored = { active_character: opened.character, active_group: opened.group };
    const context = await settingsContextOf(directories, { request });
    const current = readSettingsFor(directories, context, Object.keys(stored));
    if (Object.entries(stored).every(([name, value]) => (current[name] ?? null) === value)) return stored;
    for (const [name, value] of Object.entries(stored)) await stateSettingFor(request, name, value);
    triggerAutoSave(request.user.profile.handle, request.user.directories);
    return { ...stored, settings_hash: pageSettingsHash(readAllSettings(directories)) };
}

/**
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 */
function firstMessageStateForPage(request, chat) {
    const owner = chat.groupId === null ? { avatar: chat.avatar } : { groupId: chat.groupId };
    return countedFirstMessageState(request.user.directories, { store: chat.store, tree: chat.tree, actor: chat.session.reader(), owner });
}

/**
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string} avatar
 * @returns {Promise<{ id: number } | null>} the greeting the tab's character info shows, while the card has it
 */
async function selectedGreetingOf(request, chat, avatar) {
    const { directories } = request.user;
    const id = selectedGreeting(directories, await settingsContextOf(directories, { chat, avatar }), avatar);
    if (id === null) return null;
    return (await chat.store.lib.readGreeting(avatar, id)) === null ? null : { id };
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
        sentMacroValues(request.user.directories, chatMacroOwner(chat, sources.messages), sources),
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
    const person = await scopeMacroValues(request.user.directories, chatMacroOwner(chat, messages), [{ sources: texts, speaker: null }]);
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
 * @param {{ avatar_url?: unknown, group_id?: unknown, go_to?: unknown, fresh?: unknown, send_keys?: unknown, with_group?: unknown, with_character?: unknown, parts?: unknown, macro_sources?: unknown }} body
 *   `go_to`: the tab goes to that message first (`ChatEngine.goTo`); null: to the tree's opening
 * @returns {Promise<{ status: number, body?: object }>}
 */
async function openedChatOf(request, response, body, timing) { // TEMP-TIMING: timing param
    const chat = await timed(timing, 'o_chatOf', () => chatOf(request, body)); // TEMP-TIMING
    if (!chat) return { status: body.group_id || body.avatar_url ? 404 : 400 };
    const { chats } = chat.store;
    const fresh = body.fresh === true && !body.group_id;
    if (body.go_to === null || typeof body.go_to === 'string') {
        const went = await timed(timing, 'o_goTo', () => chats.goTo({ tree: chat.tree, node_id: body.go_to, actor: chat.session.actor() })); // TEMP-TIMING
        if (!went.ok) return { status: 404 };
        chat.session.setHeaders(response, { moved: true });
    }
    const at = fresh ? null : await timed(timing, 'o_landingOf', () => chats.landingOf(chat.tree, chat.session.reader())); // TEMP-TIMING
    const loaded = at === null ? null : await timed(timing, 'o_load', () => chats.load({ tree: chat.tree, at, session: chat.session.reader().session })); // TEMP-TIMING
    const metadata = loaded?.metadata ?? await timed(timing, 'o_metadata', () => chats.metadata(chat.tree, null, chat.session.reader().session)); // TEMP-TIMING
    const tab = chat.session.reader().session ?? sessionHeaderOf(request);
    const ui_views = typeof tab === 'string' && tab !== '' ? await timed(timing, 'o_showChat', () => ui.showChat(uiUser(request), tab, deviceHeaderOf(request), { tree: String(chat.tree) })) : []; // TEMP-TIMING
    const messages = loaded?.messages ?? [];
    const avatar = body.group_id ? null : String(body.avatar_url);
    const tempShaped = await timed(timing, 'o_shapeSent', () => shapeSent(request, chat, { messages })); // TEMP-TIMING
    const shaped = await timed(timing, 'o_personMacros', () => withPersonMacros(request, chat, messages, body.macro_sources, tempShaped)); // TEMP-TIMING
    /** @type {Promise<Record<string, any> | null> | null} */
    let card = null;
    const wholeCard = () => (card ??= avatar === null ? Promise.resolve(null) : wholeCharacter(request, avatar));
    /** @type {Promise<any> | null} */
    let group = null;
    const wholeGroup = () => (group ??= body.group_id ? groupObjects(request, [String(body.group_id)]).then(([found]) => found ?? null) : Promise.resolve(null));
    const members = body.group_id ? (await timed(timing, 'o_group', wholeGroup))?.members : null; // TEMP-TIMING
    const speakers = Array.isArray(members) ? [chat.tree, ...await timed(timing, 'o_memberIds', () => chat.store.lib.ids(TYPE.character, members.filter(m => typeof m === 'string')))] : [chat.tree]; // TEMP-TIMING
    const common = {
        ui_views,
        nameStyles: await timed(timing, 'o_nameStyles', () => pageNameStyles(request, CHAT_NAME_STYLES, speakers)), // TEMP-TIMING
        links: await timed(timing, 'o_chatLinks', () => chatLinks(request.user.directories, chat, messages, { adding: false, metadata })), // TEMP-TIMING
        chat_metadata: { ...metadata },
        messages,
        ...shaped,
        stored_sends: await timed(timing, 'o_storedSends', () => chats.storedSendKeys(chat.tree, body.send_keys)), // TEMP-TIMING
        parts: await timed(timing, 'o_parts', () => chatOpenParts(request, { avatar, groupId: body.group_id ? String(body.group_id) : null, at: messages.at(-1)?.node_id ?? null, metadata, card: wholeCard }, body.parts, timing)), // TEMP-TIMING
    };
    if (body.group_id) {
        const groupId = String(body.group_id);
        const stats = await timed(timing, 'o_chatStats', () => chat.store.lib.chatStats([chat.tree])); // TEMP-TIMING
        return {
            status: 200,
            body: {
                ...common,
                ...await timed(timing, 'o_firstMessage', () => firstMessageStateForPage(request, chat)), // TEMP-TIMING
                ...await timed(timing, 'o_endFields', () => chatEndFields(response, chat)), // TEMP-TIMING
                date_last_chat: stats.get(chat.tree)?.date_last_chat ?? 0,
                ...(body.with_group === true ? { group: await timed(timing, 'o_withGroup', wholeGroup) } : {}), // TEMP-TIMING
                ...await timed(timing, 'o_lastOpened', () => recordLastOpened(request, { character: null, group: groupId })), // TEMP-TIMING
            },
        };
    }
    const character = body.with_character === true ? await timed(timing, 'o_card', wholeCard) : null; // TEMP-TIMING
    const firstMessageState = await timed(timing, 'o_firstMessage', () => firstMessageStateForPage(request, chat)); // TEMP-TIMING
    return {
        status: 200,
        body: {
            ...common,
            ...(character ? { character } : {}),
            ...firstMessageState,
            ...await timed(timing, 'o_endFields', () => chatEndFields(response, chat)), // TEMP-TIMING
            greeting_selected: await timed(timing, 'o_greetingSelected', () => selectedGreetingOf(request, chat, String(avatar))), // TEMP-TIMING
            ...await timed(timing, 'o_lastOpened', () => recordLastOpened(request, { character: avatar, group: null })), // TEMP-TIMING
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
        const opened = request.body.open === true
            ? (await openedChatOf(request, response, { avatar_url: request.body.avatar_url, group_id: request.body.group_id, go_to: nodeId, send_keys: request.body.send_keys, parts: request.body.parts })).body
            : undefined;
        chat.session.setHeaders(response, { moved: !!nodeId });
        return response.send({ ok: true, node_id: nodeId, bookmark: String(made.bookmark), label: made.name, opened, stored: storedMessagesOf(response) ?? undefined });
    } catch (error) {
        console.error('Error bookmarking a message:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * A free name of the form "<character or group> - <token>N".
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {'Branch #' | 'Bookmark #'} [token]
 */
async function suggestedLabel(chat, token = 'Branch #') {
    const base = (await chat.store.chats.owner(chat.tree)).name;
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
 * Names a row of the chat list: renames the bookmark that names it, or the one at its message, or bookmarks its
 * message.
 */
router.post('/rename', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const name = typeof request.body?.name === 'string' ? request.body.name.trim() : '';
        const nodeId = typeof request.body?.node_id === 'string' ? request.body.node_id : '';
        const bookmark = typeof request.body?.bookmark === 'string' ? request.body.bookmark : '';
        if (!name || (!nodeId && !bookmark)) return response.sendStatus(400);
        const chat = await chatOf(request);
        if (!chat) return response.status(400).send({ error: true });
        const { chats } = chat.store;
        const at = bookmark ? null : await chats.messageOf(chat.tree, nodeId);
        if (!bookmark && !at) return response.status(409).send({ error: true, reason: 'unknown node' });
        const [there] = at ? await chats.bookmarkAt([at.id]) : [null];
        const named = bookmark || there !== null
            ? await chats.changeBookmark({ tree: chat.tree, bookmark: bookmark || String(there), change: { name } })
            : await chats.createBookmark({ tree: chat.tree, node_id: nodeId, name, actor: chat.session.actor() });
        if (!named.ok) return response.status(409).send({ error: true, reason: named.reason });
        return response.send({ ok: true, label: name, ...('bookmark' in named ? { bookmark: String(named.bookmark) } : {}) });
    } catch (error) {
        console.error('Error naming a chat list row:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * Deletes a row of the chat list: what only its line holds (`ChatEngine.deleteLine`), or, for a bookmark at a
 * message no tip shows, the bookmark.
 */
router.post('/delete', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const nodeId = typeof request.body?.node_id === 'string' ? request.body.node_id : '';
        const bookmark = typeof request.body?.bookmark === 'string' ? request.body.bookmark : '';
        if (!nodeId && !bookmark) return response.sendStatus(400);
        const chat = await chatOf(request);
        if (!chat) return response.sendStatus(400);
        const { chats } = chat.store;
        const deleted = request.body.kind === 'bookmark' || !nodeId
            ? await chats.changeBookmark({ tree: chat.tree, bookmark, change: { delete: true } })
            : await chats.deleteLine({ tree: chat.tree, node_id: nodeId, actor: chat.session.actor(), confirm: 'any' });
        if (!deleted.ok) return response.status(409).send(deleted);
        chat.session.setHeaders(response, { moved: true });
        const opened = request.body.open === true
            ? (await openedChatOf(request, response, { avatar_url: request.body.avatar_url, group_id: request.body.group_id, send_keys: request.body.send_keys, parts: request.body.parts })).body
            : undefined;
        return response.send({ ok: true, opened });
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

/**
 * Starts over from the opening: the tab goes to the tree's opening (`ChatEngine.goTo`), and the chat opens there;
 * nothing is created. With `delete_line`, what only the line ending there holds is deleted first.
 */
router.post('/new', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.sendStatus(request.body.group_id || request.body.avatar_url ? 404 : 400);
        const { chats } = chat.store;
        const actor = chat.session.actor();
        const line = typeof request.body.delete_line === 'string' && request.body.delete_line !== '' ? request.body.delete_line : null;
        if (line !== null) {
            const deleted = await chats.deleteLine({ tree: chat.tree, node_id: line, actor, confirm: 'any' });
            if (!deleted.ok) return response.status(409).send(deleted);
        }
        const went = await chats.goTo({ tree: chat.tree, node_id: null, actor });
        if (!went.ok) return response.status(400).send({ error: went.reason });
        chat.session.setHeaders(response, { moved: true });
        const opened = (await openedChatOf(request, response, { avatar_url: request.body.avatar_url, group_id: request.body.group_id, send_keys: request.body.send_keys, parts: request.body.parts })).body;
        return response.send({ ok: true, ...await chatEndFields(response, chat), opened });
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
        const result = await chat.store.chats.editMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, edits: [edit], actor: chat.session.actor(), writer: (await chat.writer?.()) ?? null });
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
        const result = await chat.store.chats.editMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, edits, actor: chat.session.actor(), writer: (await chat.writer?.()) ?? null });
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

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string[]} nodeIds the messages stored under the opening `applyPageWrites` stored
 */
async function firstAppendedBody(request, response, chat, nodeIds) {
    return { ok: true, node_ids: nodeIds, stored: storedMessagesOf(response) ?? undefined, ...await chatEndFields(response, chat), message_counts: await storedMessageCounts(request, chat, nodeIds), macro_values: await storedMessageMacros(request, chat, nodeIds), authorship: await storedAuthorship(chat, nodeIds), links: await storedChatLinks(request.user.directories, chat, nodeIds), ...await firstMessageStateForPage(request, chat) };
}

/**
 * @param {import('express').Request} request
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {{ ok: boolean, node_ids: string[] }} result what `appendMessages` did
 */
async function appendedBody(request, chat, result) {
    if (!result.ok) return result;
    return { ...result, draft: await draftWithMacros(request, chat, await endDraft(chat)), message_counts: await storedMessageCounts(request, chat, result.node_ids), macro_values: await storedMessageMacros(request, chat, result.node_ids), authorship: await storedAuthorship(chat, result.node_ids), links: await storedChatLinks(request.user.directories, chat, result.node_ids) };
}

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {string} after
 * @param {{ ok: boolean, node_id?: string | null }} result what `graftMessage` did
 */
async function graftedBody(request, response, chat, after, result) {
    if (!result.ok) return result;
    const nodeId = /** @type {string} */ (result.node_id);
    return { ...result, authorship: await storedAuthorship(chat, [nodeId]), shown: await shownLine(request, response, chat, after) };
}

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
            return response.send(await firstAppendedBody(request, response, chat, written.pushedIds));
        }
        const contents = (Array.isArray(request.body.messages) ? request.body.messages : []).map(storedForm);
        if (request.body.typed === true && contents.length === 1) {
            const same = await chat.store.chats.showSameSwipe({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, content: contents[0], typing: false, actor: chat.session.actor() });
            if (same !== null) return response.send({ ok: true, sameSwipe: await loadSameSwipe(request, response, chat, after, same) });
        }
        const sendKeys = Array.isArray(request.body.send_keys) ? request.body.send_keys : [];
        const result = await chat.store.chats.appendMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, contents, sendKeys, actor: chat.session.actor(), draftSent: chat.draftSent ?? null, writer: (await chat.writer?.()) ?? null });
        chat.session.setHeaders(response, { moved: result.ok });
        return response.status(result.ok ? 200 : 409).send(await appendedBody(request, chat, result));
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
 * The chat's opening becomes `avatar_url`'s card greeting `greeting_id`, refused unless its text still hashes to
 * `expected_hash`: in that character's chat, or in the group `group_id`'s when given (one of its members).
 */
router.post('/first-message/use-greeting', validateAvatarUrlMiddleware, async function (request, response) {
    const tempStart = performance.now(); // TEMP-TIMING
    const timing = [...(response.locals.tempTiming ?? [])]; // TEMP-TIMING
    const tempSend = response.send.bind(response); // TEMP-TIMING
    /** @type {{ name: string, desc: string }[] | null} */ // TEMP-TIMING
    let tempSizes = null; // TEMP-TIMING
    const tempSizesOf = (/** @type {any} */ sent) => { // TEMP-TIMING
        const bytes = (/** @type {any} */ v) => v === undefined ? 0 : Buffer.byteLength(JSON.stringify(v)); // TEMP-TIMING
        const token = (/** @type {string} */ path) => path.replace(/[^A-Za-z0-9_.-]/g, '_'); // TEMP-TIMING
        const out = [{ name: 'sz_total', desc: String(bytes(sent)) }]; // TEMP-TIMING
        const walk = (/** @type {any} */ value, /** @type {string} */ path, /** @type {number} */ depth) => { // TEMP-TIMING
            for (const [key, child] of Object.entries(value)) { // TEMP-TIMING
                const at = path ? `${path}.${key}` : key; // TEMP-TIMING
                const size = bytes(child); // TEMP-TIMING
                if (size > 10_000) out.push({ name: `sz_${token(at)}`, desc: String(size) }); // TEMP-TIMING
                if (Array.isArray(child) && size > 50_000) out.push({ name: `n_${token(at)}`, desc: String(child.length) }); // TEMP-TIMING
                if (child && typeof child === 'object' && !Array.isArray(child) && (depth === 0 ? key === 'opened' : depth === 1 && size > 50_000)) walk(child, at, depth + 1); // TEMP-TIMING
            } // TEMP-TIMING
        }; // TEMP-TIMING
        if (sent && typeof sent === 'object' && !Buffer.isBuffer(sent)) walk(sent, '', 0); // TEMP-TIMING
        return out; // TEMP-TIMING
    }; // TEMP-TIMING
    response.send = (/** @type {any} */ sent) => { // TEMP-TIMING
        if (tempSizes === null && sent && typeof sent === 'object' && !Buffer.isBuffer(sent)) tempSizes = tempSizesOf(sent); // TEMP-TIMING
        if (!response.headersSent) response.setHeader('Server-Timing', [...timing, { name: 'total', dur: performance.now() - tempStart }, ...(tempSizes ?? [])].map((/** @type {{ name: string, dur?: number, desc?: string }} */ t) => `${t.name}${t.dur === undefined ? '' : `;dur=${t.dur.toFixed(1)}`}${t.desc === undefined ? '' : `;desc="${t.desc}"`}`).join(', ')); // TEMP-TIMING
        return tempSend(sent); // TEMP-TIMING
    }; // TEMP-TIMING
    try {
        const avatar = String(request.body.avatar_url || '');
        if (!avatar) return response.status(400).send({ error: 'avatar_url is required' });
        const groupId = typeof request.body.group_id === 'string' && request.body.group_id !== '' ? request.body.group_id : null;
        const { greeting_id: id, expected_hash: expectedHash } = request.body;
        if (!Number.isInteger(id) || id < 0) return response.status(400).send({ error: 'greeting_id must be a non-negative integer' });
        const owner = groupId === null ? { avatar_url: avatar } : { group_id: groupId };
        const chat = await timed(timing, 'chatOf', () => chatOf(request, owner)); // TEMP-TIMING
        if (!chat) return response.status(404).send({ error: 'unknown chat' });
        const greeting = await timed(timing, 'readGreeting', () => chat.store.lib.readGreeting(avatar, id)); // TEMP-TIMING
        if (!greeting || hashGreetingText(greeting.text) !== expectedHash) return response.status(409).send({ ok: false, reason: 'the greeting changed' });
        const [character] = await timed(timing, 'ids', () => chat.store.lib.ids(TYPE.character, [avatar])); // TEMP-TIMING
        if (character === null) return response.status(409).send({ ok: false, reason: 'no such greeting' });
        const used = await timed(timing, 'useCardGreeting', () => chat.store.chats.useCardGreeting({ tree: chat.tree, greeting: { card: character, id }, actor: chat.session.actor(), timing })); // TEMP-TIMING
        if (!used.ok) return response.status(409).send(used);
        chat.session.setHeaders(response, { moved: true });
        const { body } = await timed(timing, 'openedChatOf', () => openedChatOf(request, response, { ...owner, send_keys: request.body.send_keys, parts: request.body.parts }, timing)); // TEMP-TIMING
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
        if (insertAt === null) return response.status(400).send({ error: 'insertAt is { last: true }, { first: true }, { after: <node id> } or { from: <node id> }' });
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
                const added = await chats.addFirstMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, contents, insertAt, actor, writer: (await chat.writer?.()) ?? null, keep: chat.session.actor().session ?? undefined });
                return response.send({ ...added, ...await firstMessageStateForPage(request, chat) });
            }
            const [parent] = await chats.externalIds([(s?.parent)]);
            const nodeIds = [];
            /** @type {import('../chat-engine.js').InsertPosition} */
            let next = insertAt;
            for (const content of contents) {
                const added = await chats.appendMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after: parent, contents: [content], insertAt: next, actor, writer: (await chat.writer?.()) ?? null });
                if (!added.ok) return response.status(409).send(added);
                nodeIds.push(added.node_ids[0]);
                if ('first' in next || 'after' in next) next = { after: added.node_ids[0] };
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
            sendKey: typeof request.body.send_key === 'string' ? request.body.send_key : null, actor: chat.session.actor(), writer: (await chat.writer?.()) ?? null,
        });
        chat.session.setHeaders(response, { moved: result.ok });
        return response.status(result.ok ? 200 : 409).send(await graftedBody(request, response, chat, after, result));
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
        return response.status(result.ok ? 200 : 409).send(result.ok && !preview ? { ...result, shown: await shownLine(request, response, chat, request.body.below) } : result);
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
        const preview = request.body.preview === true;
        const result = await chat.store.chats.deleteSubtree({
            tree: chat.tree, node_id: node, actor: chat.session.actor(),
            preview, confirm: request.body.confirm,
        });
        chat.session.setHeaders(response, { moved: result.ok && !preview });
        return response.status(result.ok ? 200 : 409).send(result.ok && !preview ? { ...result, ...await chatEndFields(response, chat) } : result);
    } catch (error) {
        console.error('Error deleting alternative:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {unknown} given a select's `sibling`: `{ parent, index }`, `parent` the stored message whose reply at `index`
 *   to go to, null for the tree's opening at `index`
 * @returns {{ parent: string | null, index: number } | null}
 */
function siblingOf(given) {
    const g = /** @type {Record<string, unknown> | null} */ (given && typeof given === 'object' ? given : null);
    if (!g || !Number.isInteger(g.index) || /** @type {number} */ (g.index) < 0) return null;
    if (g.parent !== null && (typeof g.parent !== 'string' || g.parent === '')) return null;
    return { parent: /** @type {string | null} */ (g.parent), index: /** @type {number} */ (g.index) };
}

/**
 * The answer to a select that reached a card greeting no stored opening holds: the greeting as the opening the session
 * shows, with the first-message state
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 */
async function cardGreetingReached(request, response, chat) {
    chat.session.setHeaders(response, { moved: true });
    const firstMessage = await firstMessageStateForPage(request, chat);
    const shown = /** @type {any} */ (firstMessage).first_message;
    const message = shown ? { ...shown } : undefined;
    if (message) delete message.greeting;
    const shaped = await shapeSent(request, chat, { messages: message ? [message] : [] });
    return { ok: true, ...shaped, message, messages: [], ...await chatEndFields(response, chat), ...firstMessage };
}

/**
 * @param {unknown} given a page's name for a message: `{ node_id }` for a stored one, `{ greeting_id, avatar }` for a
 *   card greeting no stored opening holds
 * @param {import('../chat-request.js').ChatContext} chat
 * @returns {Promise<{ node_id: string } | { greeting: import('../chat-engine.js').GreetingRef } | null>}
 */
async function messageNamed(given, chat) {
    const g = /** @type {Record<string, unknown> | null} */ (given && typeof given === 'object' ? given : null);
    if (typeof g?.node_id === 'string' && g.node_id !== '') return { node_id: g.node_id };
    if (!Number.isInteger(g?.greeting_id) || typeof g?.avatar !== 'string' || g.avatar === '') return null;
    const [card] = await chat.store.lib.ids(TYPE.character, [g.avatar]);
    return card === null ? null : { greeting: { card, id: /** @type {number} */ (g.greeting_id) } };
}

/**
 * @param {unknown} given a select's `beside`: `{ of, side }`, `of` the message moved from as `messageNamed` takes it,
 *   `side` 'before' or 'after' (`ChatEngine.goBeside`)
 * @param {import('../chat-request.js').ChatContext} chat
 */
async function besideOf(given, chat) {
    const g = /** @type {Record<string, unknown> | null} */ (given && typeof given === 'object' ? given : null);
    if (!g || (g.side !== 'before' && g.side !== 'after')) return null;
    const of = await messageNamed(g.of, chat);
    return of === null ? null : { of, side: /** @type {'before' | 'after'} */ (g.side) };
}

/**
 * The line the tab shows, for a page to show in place of its own: what a write that changes it answers with, and a
 * refused move. Below `below` when the line has it (`below` then names it), else from its opening (`below` null, with
 * the opening the session shows).
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {unknown} [below] the message the page shows above what the write changed
 */
async function shownLine(request, response, chat, below) {
    const { chats } = chat.store;
    const reader = chat.session.reader();
    const loaded = await chats.load({ tree: chat.tree, at: await chats.landingOf(chat.tree, reader), session: reader.session });
    const line = loaded?.messages ?? [];
    const at = typeof below === 'string' && below !== '' ? line.findIndex(m => m.node_id === below) : -1;
    const messages = line.slice(at + 1);
    const metadata = loaded?.metadata ?? await chats.metadata(chat.tree, null, reader.session);
    return {
        below: at < 0 ? null : below,
        messages,
        ...await shapeSent(request, chat, { messages }),
        chat_metadata: metadata,
        links: await chatLinks(request.user.directories, chat, messages, { adding: at >= 0, metadata }),
        ...await chatEndFields(response, chat),
        ...(at < 0 ? await firstMessageStateForPage(request, chat) : {}),
    };
}

/**
 * The siblings beside each message named (`of`, as `messageNamed` takes them), as a left or right move would show them
 * (`ChatEngine.nearSiblings`), in the order named; null for one the chat doesn't have
 */
router.post('/near-siblings', validateAvatarUrlMiddleware, async function (request, response) {
    const tempStart = performance.now(); // TEMP-TIMING
    const timing = [...(response.locals.tempTiming ?? [])]; // TEMP-TIMING
    const tempSend = response.send.bind(response); // TEMP-TIMING
    response.send = (/** @type {any} */ sent) => { // TEMP-TIMING
        const tempSize = sent && typeof sent === 'object' && !Buffer.isBuffer(sent) ? [{ name: 'sz_total', desc: String(Buffer.byteLength(JSON.stringify(sent))) }] : []; // TEMP-TIMING
        if (!response.headersSent) response.setHeader('Server-Timing', [...timing, { name: 'total', dur: performance.now() - tempStart }, ...tempSize].map((/** @type {{ name: string, dur?: number, desc?: string }} */ t) => `${t.name}${t.dur === undefined ? '' : `;dur=${t.dur.toFixed(1)}`}${t.desc === undefined ? '' : `;desc="${t.desc}"`}`).join(', ')); // TEMP-TIMING
        return tempSend(sent); // TEMP-TIMING
    }; // TEMP-TIMING
    try {
        if (!Array.isArray(request.body.of)) return response.status(400).send({ error: 'of is required' });
        const chat = await timed(timing, 'chatOf', () => chatOf(request)); // TEMP-TIMING
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const named = await timed(timing, 'messageNamed', () => Promise.all(request.body.of.slice(0, 1000).map((/** @type {unknown} */ given) => messageNamed(given, chat)))); // TEMP-TIMING
        const found = await timed(timing, 'nearSiblings', () => chat.store.chats.nearSiblings({ tree: chat.tree, of: /** @type {any[]} */ (named.filter(n => n !== null)), actor: chat.session.reader() })); // TEMP-TIMING
        let at = 0;
        const near = named.map(n => (n === null ? null : found[at++]));
        const lines = near.flatMap(sides => (sides ? [sides.before, sides.after] : [])).filter(line => line !== null);
        const messages = lines.flatMap(line => line.filter(m => typeof m.node_id === 'string'));
        const swipes = lines.flatMap(line => line.filter(m => typeof m.node_id !== 'string'));
        const shaped = await timed(timing, 'shapeSent', () => shapeSent(request, chat, { messages, swipes })); // TEMP-TIMING
        const tempLinks = await timed(timing, 'chatLinks', () => chatLinks(request.user.directories, chat, messages)); // TEMP-TIMING
        return response.send({ ok: true, near, ...shaped, links: tempLinks }); // TEMP-TIMING
    } catch (error) {
        console.error('Error reading the siblings beside messages:', error);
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
        const { chats } = chat.store;
        const actor = chat.session.actor();
        const sibling = siblingOf(request.body.sibling);
        const beside = await besideOf(request.body.beside, chat);
        const message = child || !request.body.message ? null : await messageNamed(request.body.message, chat);
        if (!child && (beside || message)) {
            const went = beside
                ? await chats.goBeside({ tree: chat.tree, ...beside, actor })
                : await chats.goToMessage({ tree: chat.tree, to: /** @type {NonNullable<typeof message>} */ (message), actor });
            if (!went.ok) return response.status(409).send({ ok: false, reason: went.reason, shown: await shownLine(request, response, chat) });
            if (went.node_id === null) return response.send(await cardGreetingReached(request, response, chat));
            child = went.node_id;
        } else if (!child && sibling) {
            const went = await chats.goToSibling({ tree: chat.tree, ...sibling, actor });
            if (!went.ok) return response.status(409).send({ ok: false, reason: went.reason });
            if (went.node_id === null) return response.send(await cardGreetingReached(request, response, chat));
            child = went.node_id;
        } else if (!child) {
            return response.status(400).send({ error: 'node_id, message, beside or sibling is required' });
        } else if (!(await chats.goTo({ tree: chat.tree, node_id: child, actor })).ok) {
            return response.status(409).send({ ok: false, reason: 'unknown node' });
        }
        chat.session.setHeaders(response, { moved: true });
        const loaded = await chats.load({ tree: chat.tree, at: await chats.landingOf(chat.tree, actor), session: actor.session });
        const messages = loaded?.messages ?? [];
        const at = messages.findIndex(m => m.node_id === child);
        const sent = at === -1 ? [] : request.body.with_ancestry ? messages : messages.slice(at);
        const shaped = await shapeSent(request, chat, { messages: sent });
        return response.send({
            ok: true,
            ...shaped,
            ...(at === -1 ? {} : { message: messages[at] }),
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
        const merged = await chats.mergeMetadata({ tree: chat.tree, at, set, unset, actor });
        chat.session.setHeaders(response);
        if (!merged.ok) {
            const there = await chats.stateAt({ tree: chat.tree, at, session: actor.session });
            return response.status(409).send({ ok: false, reason: merged.reason, state: there && 'state' in there ? there.state : {} });
        }
        const counts = await textCounts(request.user.directories, await settingsContextOf(request.user.directories, { avatar: body.avatar_url ?? null, groupId: body.group_id ?? null, request }), chatTexts(set)).catch((error) => {
            console.error('Could not count the chat\'s texts:', error);
            return null;
        });
        return response.send({ ok: true, ...(counts ? { text_counts: counts } : {}) });
    } catch (error) {
        console.error('Error saving chat metadata:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * The metadata at the chat's line where the request's session is
 * @param {import('../chat-request.js').ChatContext} chat
 * @returns {Promise<{ at: string | null, state: Record<string, unknown> }>}
 */
async function landedMetadata(chat) {
    const actor = chat.session.actor();
    const at = await chat.store.chats.landingOf(chat.tree, actor);
    const there = await chat.store.chats.stateAt({ tree: chat.tree, at, session: actor.session });
    return { at, state: there && 'state' in there ? there.state : {} };
}

/**
 * Writes changes made from the chat's metadata where the request's session is, as `/metadata` writes them
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {(state: Record<string, unknown>) => { set?: Record<string, unknown>, unset?: string[] }} edit
 * @returns {Promise<boolean>} whether they were written; when not, the refusal is sent
 */
async function editMetadata(response, chat, edit) {
    const actor = chat.session.actor();
    const at = await chat.store.chats.landingOf(chat.tree, actor);
    const merged = await chat.store.chats.mergeMetadata({ tree: chat.tree, at, set: {}, unset: [], actor, edit });
    chat.session.setHeaders(response);
    if (merged.ok) return true;
    response.status(409).send({ ok: false, reason: merged.reason });
    return false;
}

/**
 * Stores a message after `after_node_id` as `/message/append` does, or between it and `before_node_id` as
 * `/message/graft` does, and answers as that route does, with the line the tab shows (`shown`, as `/message/graft` has
 * it). With no `after_node_id` it goes under the unstored opening `first_message` as `/message/append` stores it, or,
 * in a chat with no stored message, is the opening.
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {import('../chat-request.js').ChatContext} chat
 * @param {Record<string, any>} message
 */
async function storeMessage(request, response, chat, message) {
    const body = request.body;
    const after = typeof body.after_node_id === 'string' ? body.after_node_id : '';
    const before = typeof body.before_node_id === 'string' ? body.before_node_id : '';
    const sendKey = typeof body.send_key === 'string' ? body.send_key : null;
    if (after === '') {
        if (body.first_message === undefined && await chat.store.chats.hasFirstMessages(chat.tree)) {
            return response.status(400).send({ error: 'after_node_id or first_message is required in a chat with messages' });
        }
        const one = { refs: [sendKey ?? ''], messages: [message] };
        const written = await applyPageWrites(response, chat, body.first_message === undefined
            ? { node_id: null, first_message: one, page_metadata: body.page_metadata }
            : { node_id: null, first_message: body.first_message, page_metadata: body.page_metadata, page_messages: one });
        if (!written) return;
        chat.session.setHeaders(response, { moved: true });
        const opening = /** @type {string} */ (written.nodeId);
        const nodeIds = body.first_message === undefined ? [opening] : written.pushedIds;
        return response.send({ ...await firstAppendedBody(request, response, chat, nodeIds), shown: await shownLine(request, response, chat, null) });
    }
    const actor = chat.session.actor();
    const writer = (await chat.writer?.()) ?? null;
    const content = storedForm(message);
    if (before !== '') {
        const result = await chat.store.chats.graftMessage({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, before, content, sendKey, actor, writer });
        chat.session.setHeaders(response, { moved: result.ok });
        return response.status(result.ok ? 200 : 409).send(await graftedBody(request, response, chat, after, result));
    }
    const result = await chat.store.chats.appendMessages({ tree: chat.tree, treeSpeaker: chat.treeSpeaker, after, contents: [content], sendKeys: [sendKey], actor, writer });
    chat.session.setHeaders(response, { moved: result.ok });
    if (!result.ok) return response.status(409).send(result);
    return response.send({ ...await appendedBody(request, chat, result), shown: await shownLine(request, response, chat, after) });
}

/**
 * @param {any} body
 * @returns {string | null} why the body doesn't say where a message goes and what it says
 */
function messageRequestRefusal(body) {
    if (body.after_node_id !== undefined && typeof body.after_node_id !== 'string') return 'after_node_id must be a string';
    if (body.before_node_id !== undefined && (typeof body.before_node_id !== 'string' || typeof body.after_node_id !== 'string' || body.after_node_id === '')) return 'before_node_id must be a string, with after_node_id';
    if (body.first_message !== undefined && body.after_node_id) return 'first_message is only for a message with no after_node_id';
    if (typeof body.text !== 'string') return 'text must be a string';
    if (body.compact !== undefined && typeof body.compact !== 'boolean') return 'compact must be a boolean';
    return null;
}

router.post('/message/send-as', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const body = request.body;
        const refusal = messageRequestRefusal(body)
            ?? (typeof body.name !== 'string' || body.name.trim() === '' ? 'name is required' : null)
            ?? (body.avatar !== undefined && typeof body.avatar !== 'string' ? 'avatar must be a string' : null);
        if (refusal !== null) return response.status(400).send({ error: refusal });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const name = body.name.trim();
        const character = await characterNamed(chat, name);
        const avatarCharacter = body.avatar ? await characterNamed(chat, body.avatar) : character;
        if (body.avatar && !avatarCharacter) return response.status(409).send({ ok: false, reason: 'unknown avatar character' });
        const message = characterMessage({ text: body.text, name, character, avatarCharacter, chatAvatar: chat.avatar, compact: body.compact === true });
        return await storeMessage(request, response, chat, message);
    } catch (error) {
        console.error('Error sending a message as a character:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/narrator', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const body = request.body;
        const refusal = messageRequestRefusal(body) ?? (body.name !== undefined && typeof body.name !== 'string' ? 'name must be a string' : null);
        if (refusal !== null) return response.status(400).send({ error: refusal });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        const chatMetadata = body.name === undefined ? (await landedMetadata(chat)).state : {};
        const message = narratorMessage({ text: body.text, name: body.name ?? null, chatMetadata, compact: body.compact === true });
        return await storeMessage(request, response, chat, message);
    } catch (error) {
        console.error('Error sending a narrator message:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/message/comment', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const refusal = messageRequestRefusal(request.body);
        if (refusal !== null) return response.status(400).send({ error: refusal });
        const chat = await chatOf(request);
        if (!chat) return response.status(409).send({ ok: false, reason: 'unknown chat' });
        return await storeMessage(request, response, chat, commentMessage({ text: request.body.text, compact: request.body.compact === true }));
    } catch (error) {
        console.error('Error sending a comment:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/injections/list', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const chat = await chatOf(request);
        if (!chat) return response.status(404).send({ ok: false, reason: 'unknown chat' });
        const { state } = await landedMetadata(chat);
        const injections = Object.fromEntries(Object.entries(storedInjections(state)).map(([id, entry]) => [id, shownInjection(entry)]));
        return response.send({ injections });
    } catch (error) {
        console.error('Error listing the chat\'s injections:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/injections/set', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const id = request.body.id;
        if (typeof id !== 'string' || id === '') return response.status(400).send({ error: 'id is required' });
        const injection = injectionOf(request.body);
        if (typeof injection === 'string') return response.status(400).send({ error: injection });
        const chat = await chatOf(request);
        if (!chat) return response.status(404).send({ ok: false, reason: 'unknown chat' });
        /** @type {Record<string, unknown>} */
        let injections = {};
        const written = await editMetadata(response, chat, state => {
            injections = { ...storedInjections(state), [id]: injection };
            return { set: { [CHAT_INJECTIONS_KEY]: injections } };
        });
        if (written) return response.send({ ok: true, [CHAT_INJECTIONS_KEY]: injections });
    } catch (error) {
        console.error('Error setting a chat injection:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/injections/remove', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const { id, all } = request.body;
        if (all !== true && (typeof id !== 'string' || id === '')) return response.status(400).send({ error: 'id or all: true is required' });
        const chat = await chatOf(request);
        if (!chat) return response.status(404).send({ ok: false, reason: 'unknown chat' });
        /** @type {string[]} */
        let removed = [];
        /** @type {Record<string, unknown> | undefined} */
        let injections;
        const written = await editMetadata(response, chat, state => {
            const stored = storedInjections(state);
            removed = Object.keys(stored).filter(key => all === true || key === id);
            if (removed.length === 0) return {};
            injections = Object.fromEntries(Object.entries(stored).filter(([key]) => !removed.includes(key)));
            return { set: { [CHAT_INJECTIONS_KEY]: injections } };
        });
        if (written) return response.send({ ok: true, removed, ...(injections === undefined ? {} : { [CHAT_INJECTIONS_KEY]: injections }) });
    } catch (error) {
        console.error('Error removing chat injections:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * @param {import('express').Request} request
 * @returns {Promise<{ chat: import('../chat-request.js').ChatContext, book: string, entry: Record<string, any>, effect: string } | { status: number, refusal: object }>}
 */
async function timedEffectRequest(request) {
    const { book, uid, effect } = request.body;
    if (typeof book !== 'string' || book === '') return { status: 400, refusal: { error: 'book is required' } };
    if (!Number.isInteger(uid) || uid < 0) return { status: 400, refusal: { error: 'uid must be a non-negative integer' } };
    if (!SETTABLE_TIMED_EFFECTS.includes(effect)) return { status: 400, refusal: { error: `effect is one of ${SETTABLE_TIMED_EFFECTS.join(', ')}` } };
    const chat = await chatOf(request);
    if (!chat) return { status: 404, refusal: { ok: false, reason: 'unknown chat' } };
    const found = await chat.store.lib.books.entryOfFile(book, String(uid));
    if (typeof found === 'string') return { status: 404, refusal: { error: found === 'missing' ? `Lorebook '${book}' not found` : `Entry uid '${uid}' not found in lorebook '${book}'` } };
    return { chat, book, entry: found.entry, effect };
}

/**
 * The chat's line and metadata where the request's session is
 * @param {import('../chat-request.js').ChatContext} chat
 */
async function landedLine(chat) {
    const actor = chat.session.actor();
    const loaded = await chat.store.chats.load({ tree: chat.tree, at: await chat.store.chats.landingOf(chat.tree, actor), session: actor.session });
    return loaded ?? { messages: [], metadata: {} };
}

router.post('/timed-effect/get', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const asked = await timedEffectRequest(request);
        if ('refusal' in asked) return response.status(asked.status).send(asked.refusal);
        const { chat, book, entry, effect } = asked;
        const { messages, metadata } = await landedLine(chat);
        const active = timedEffectOf(metadata, effect, timedEffectKey(book, entry));
        return response.send({ active: active !== null, remaining: active === null ? 0 : Number(active.end) - scannedMessageCount(messages) });
    } catch (error) {
        console.error('Error reading a timed effect:', error);
        return response.status(500).send({ error: true });
    }
});

router.post('/timed-effect/set', validateAvatarUrlMiddleware, async function (request, response) {
    try {
        const active = request.body.active;
        if (typeof active !== 'boolean') return response.status(400).send({ error: 'active must be a boolean' });
        const asked = await timedEffectRequest(request);
        if ('refusal' in asked) return response.status(asked.status).send(asked.refusal);
        const { chat, book, entry, effect } = asked;
        if (!entry[effect]) return response.status(409).send({ ok: false, reason: `the entry has no ${effect}` });
        const start = scannedMessageCount((await landedLine(chat)).messages);
        /** @type {Record<string, unknown>} */
        let effects = {};
        const written = await editMetadata(response, chat, state => {
            effects = withTimedEffect(state, { book, entry, effect, active, start });
            return { set: { [TIMED_EFFECTS_KEY]: effects } };
        });
        if (written) return response.send({ ok: true, [TIMED_EFFECTS_KEY]: effects });
    } catch (error) {
        console.error('Error setting a timed effect:', error);
        return response.status(500).send({ error: true });
    }
});

/**
 * Exports the line ending at a message as plain text.
 */
router.post('/export', validateAvatarUrlMiddleware, async function (request, response) {
    const nodeId = typeof request.body?.node_id === 'string' ? request.body.node_id : '';
    if (!nodeId) return response.sendStatus(400);
    const exportfilename = request.body.exportfilename;
    try {
        const chat = await chatOf(request);
        const loaded = chat && await chat.store.chats.messageOf(chat.tree, nodeId) ? await chat.store.chats.load({ tree: chat.tree, at: nodeId }) : null;
        if (!loaded) {
            return response.status(404).json({ message: 'Could not find the messages to export.' });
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
 * @returns {Promise<string | null | undefined>} the last message stored, where the tab goes so the line is listed;
 *   null when none is, undefined when the chat couldn't be stored
 */
async function importChatText(request, chat, chatText) {
    const lines = chatText.split('\n').map(line => tryParse(line)).filter(x => x);
    const header = lines.length && !('mes' in lines[0]) ? lines.shift() : null;
    const messages = splitImportedReasoning(lines, await readReasoningFormat(request.user.directories, { avatar: chat.avatar, groupId: chat.groupId }));
    const actor = chat.session.actor();
    const imported = await chat.store.chats.importChat({
        tree: chat.tree, treeSpeaker: chat.treeSpeaker, name: null, messages, metadata: header?.chat_metadata, actor, bookmark: false,
    });
    if (!imported.ok) return undefined;
    const end = imported.node_ids.at(-1) ?? null;
    if (end !== null) await chat.store.chats.goTo({ tree: chat.tree, node_id: end, actor });
    return end;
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
        const end = await importChatText(request, chat, fs.readFileSync(pathToUpload, 'utf8'));
        if (end === undefined) {
            console.error('Group chat import failed: the chat could not be stored.');
            return response.send({ error: true });
        }
        chat.session.setHeaders(response, { moved: true });
        return response.send({ res: true, node_id: end });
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
    /** @type {(string | null)[]} */
    const ends = [];
    let notSaved = 0;
    const pathToUpload = path.join(request.file.destination, request.file.filename);

    try {
        const chat = await chatOf(request, { avatar_url: request.body.avatar_url });
        if (!chat) return response.send({ error: true });
        const data = fs.readFileSync(pathToUpload, 'utf8');
        const store = async (/** @type {string} */ chatText) => {
            const end = await importChatText(request, chat, chatText);
            if (end === undefined) notSaved++;
            else ends.push(end);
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
        chat.session.setHeaders(response, { moved: ends.length > 0 });
        return notSaved
            ? response.send({ error: true, message: `${notSaved} of the chats could not be saved.`, node_ids: ends })
            : response.send({ res: true, node_ids: ends });
    } catch (error) {
        console.error(error);
        return response.send({ error: true });
    } finally {
        if (fs.existsSync(pathToUpload)) fs.unlinkSync(pathToUpload);
    }
});

const SEARCH_PAGE_MAX = 500;

/**
 * @param {import('../chat-engine.js').ListRow} r
 */
function listedRow(r) {
    return {
        node_id: r.at,
        kind: r.kind,
        label: r.name,
        bookmark: r.bookmark,
        ...(r.bookmark !== null ? { thing: `bookmark-${r.bookmark}` } : {}),
        split: r.split === null ? null : { number: r.split.number },
        others: r.others,
        group: r.group,
        message_count: r.message_count,
        last_mes: r.last_activity ?? '',
        preview_message: getPreviewMessage(r.last_mes ?? undefined),
        position: r.position,
    };
}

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
        const search = typeof query === 'string' ? query : '';
        const bookmarksOnly = request.body.bookmarks_only === true;
        if (limit !== undefined) {
            const after = typeof request.body.cursor === 'string' && /^\d+:\d+:\d+$/.test(request.body.cursor) ? request.body.cursor : undefined;
            const scanCursor = typeof request.body.scan_cursor === 'string' && /^m\d+$/.test(request.body.scan_cursor) ? request.body.scan_cursor : undefined;
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, after, limit, scanCursor, bookmarksOnly });
            const results = page.rows.map(listedRow);
            const nameStyles = await pageNameStyles(request, CHATS_NAME_STYLES, results.map(r => r.thing), { adding: after !== undefined || scanCursor !== undefined });
            return response.send({ results, nameStyles, cursor: page.more && page.next !== undefined ? page.next : null, scan_cursor: page.scanCursor ?? null, exact: page.exact });
        }
        const results = [];
        const seen = new Set();
        const add = (/** @type {import('../chat-engine.js').ListRow[]} */ rows) => {
            for (const r of rows) {
                if (!seen.has(r.position)) {
                    seen.add(r.position);
                    results.push(listedRow(r));
                }
            }
        };
        /** @type {string | undefined} */
        let after;
        /** @type {string | undefined} */
        let scanCursor;
        for (;;) {
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, after, limit: SEARCH_PAGE_MAX, bookmarksOnly });
            add(page.rows);
            scanCursor ??= page.scanCursor;
            if (!page.more || page.next === undefined) break;
            after = page.next;
        }
        while (scanCursor !== undefined) {
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, limit: SEARCH_PAGE_MAX, scanCursor, bookmarksOnly });
            add(page.rows);
            scanCursor = page.scanCursor;
        }
        return response.send(results);
    } catch (error) {
        console.error('Chat search error:', error);
        return response.status(500).json({ error: 'Search failed' });
    }
});

const RECENT_MAX = 1000;

const TAB_SESSION_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Starts a page of a tab (`startTab`): `session`, the tab's own, else none for a tab that needs one, leaving `from` at
 * its place `length` and `cursor`. Answers the tab's session and its place.
 */
router.post('/session/start', async function (request, response) {
    try {
        const { session = null, from = null, length = 0, cursor = 0 } = request.body ?? {};
        const count = (/** @type {unknown} */ n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;
        const key = (/** @type {unknown} */ k) => k === null || (typeof k === 'string' && TAB_SESSION_KEY.test(k));
        if (!key(session) || !key(from) || (session !== null && from !== null) || !count(length) || !count(cursor)) {
            return response.status(400).send({ error: 'invalid tab start' });
        }
        const store = await requestStore(request);
        return response.send(await startTab(store, { user: request.user.profile.handle, session, from, position: from === null ? null : { length, cursor } }));
    } catch (error) {
        console.error('Starting a tab failed:', error);
        return response.sendStatus(500);
    }
});

/**
 * Every character's and group's tips (`ChatEngine.recentRows`), the latest first, after the pinned ones: `pinned`
 * names messages, each by its node id and its character or group.
 */
router.post('/recent', async function (request, response) {
    try {
        const paged = request.body.paged === true;
        const before = typeof request.body.before === 'string' && /^[\w-]+$/.test(request.body.before) ? request.body.before : null;
        /** @type {{ node_id?: string, avatar?: string, group?: string }[]} */
        const pinnedChats = Array.isArray(request.body.pinned) && before === null ? request.body.pinned : [];
        const max = Math.min(RECENT_MAX, Math.max(0, parseInt(request.body.max ?? RECENT_MAX) || 0));
        const withMetadata = !!request.body.metadata;
        const store = await requestStore(request);
        const { chats } = store;

        const ownerOf = async (/** @type {bigint} */ tree) => {
            const [key] = await store.lib.store.libraryKeys([tree]);
            if (!key) return null;
            return key.type === TYPE.group ? { group: key.key } : { avatar: key.key };
        };
        const info = (/** @type {import('../chat-engine.js').ListRow} */ r, /** @type {{ avatar?: string, group?: string }} */ owner) => ({
            node_id: r.at,
            kind: r.kind,
            label: r.name,
            bookmark: r.bookmark,
            thing: String(r.tree),
            ...(r.bookmark !== null ? { label_thing: `bookmark-${r.bookmark}` } : {}),
            ...owner,
            split: r.split === null ? null : { number: r.split.number },
            others: r.others,
            chat_items: r.message_count,
            mes: r.last_mes ?? '[No messages]',
            last_mes: r.last_activity,
            chat_metadata: withMetadata ? r.chat_metadata : undefined,
        });

        const pinned = [];
        for (const pin of pinnedChats) {
            const owner = typeof pin.group === 'string' && pin.group !== '' ? { group: pin.group } : typeof pin.avatar === 'string' && pin.avatar !== '' ? { avatar: pin.avatar } : null;
            if (!owner || typeof pin.node_id !== 'string') continue;
            const chat = await chatContext(request, owner);
            if (!chat) continue;
            for (const row of await chats.messageRows(chat.tree, [pin.node_id], withMetadata)) pinned.push(info(row, owner));
        }
        const recent = await chats.recentRows({ before, limit: max, withMetadata });
        const rows = [];
        for (const r of recent.rows) {
            const owner = await ownerOf(r.tree);
            if (!owner) continue;
            if (pinned.some(p => p.node_id === r.at)) continue;
            rows.push(info(r, owner));
        }
        if (paged) {
            const recentChats = [...pinned, ...rows];
            const nameStyles = await pageNameStyles(request, RECENT_NAME_STYLES, recentChats.flatMap(c => [c.thing, c.label_thing]), { adding: before !== null });
            return response.send({ chats: recentChats, nameStyles, next: recent.next });
        }
        return response.send([...pinned, ...rows]);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});
