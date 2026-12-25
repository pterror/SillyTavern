/**
 * Chat files of other programs, read into upstream's form (`src/upstream-chat.js`).
 */
import { isChatHeaderEntry, parseChatFile } from './chat-header.js';

/**
 * @typedef {{ header: Record<string, any> | null, messages: Record<string, any>[] }} UpstreamChat
 * @typedef {{ user: string, character: string }} Names what messages of the user and of the character are called by
 */

/**
 * @param {Names} names
 * @param {boolean} isUser
 * @param {string} text
 * @param {{ name?: string, date?: Date }} [o]
 */
const message = (names, isUser, text, { name, date = new Date() } = {}) => ({
    name: name ?? (isUser ? names.user : names.character),
    is_user: isUser,
    send_date: date.toISOString(),
    mes: text,
    extra: {},
});

/** @type {(data: { data_visible: [string, string][] }, names: Names) => Record<string, any>[][]} */
const ooba = ({ data_visible: turns }, names) => [turns.flatMap(([user, character]) => [
    ...(user ? [message(names, true, user)] : []),
    ...(character ? [message(names, false, character)] : []),
])];

/** @type {(data: { messages: { userId?: string, msg: string }[] }, names: Names) => Record<string, any>[][]} */
const agnai = ({ messages }, names) => [messages.map(({ userId, msg }) => message(names, userId != null && userId !== '', msg))];

/** @type {(data: { histories: { histories?: { msgs: { src: { is_human: boolean }, text: string }[] }[] } }, names: Names) => Record<string, any>[][]} */
const caiTools = ({ histories }, names) => (histories.histories ?? []).map(({ msgs }) => msgs.map(({ src, text }) => message(names, src.is_human, text)));

/** @type {(data: { savedsettings: { chatname: string, chatopponent: string }, actions: string[], prompt?: string }) => Record<string, any>[][]} */
function koboldLite({ savedsettings, actions, prompt }) {
    const input = '{{[INPUT]}}';
    const names = { user: String(savedsettings.chatname), character: String(savedsettings.chatopponent).split('||$||')[0] };
    const texts = prompt != null && prompt !== '' ? [prompt, ...actions] : actions;
    return [texts.map(text => message(names, text.includes(input), text.replaceAll(input, '').replaceAll('{{[OUTPUT]}}', '').trim()))];
}

/** @type {(data: { data: { message: { role: string, name?: string, time?: number | string, data?: string }[] } }, names: Names) => Record<string, any>[][]} */
const risu = ({ data }, names) => [data.message.map(({ role, name, time, data: text }) => message(names, role === 'user', text ?? '', { name, date: new Date(Number(time ?? Date.now())) }))];

/**
 * Chub's chats are upstream's, except that texts can be objects.
 * @param {Record<string, any>} given
 */
function withPlainTexts(given) {
    const plain = (/** @type {any} */ text) => (text && typeof text === 'object' && 'message' in text ? text.message : text);
    return { ...given, mes: plain(given.mes), ...(Array.isArray(given.swipes) ? { swipes: given.swipes.map(plain) } : {}) };
}

/**
 * @param {string} text of a file
 * @param {'json' | 'jsonl'} type
 * @param {Names} names
 * @returns {UpstreamChat[] | { error: string }}
 */
export function readForeignChats(text, type, names) {
    if (type === 'jsonl') {
        const first = JSON.parse(text.split('\n', 1)[0]);
        if (!isChatHeaderEntry(first) && first?.name === undefined) return { error: 'Not a chat file.' };
        const parsed = parseChatFile(text);
        return 'error' in parsed ? parsed : [{ header: parsed.header, messages: parsed.messages.map(withPlainTexts) }];
    }
    const data = JSON.parse(text);
    const chats = data.savedsettings !== undefined ? koboldLite(data)
        : data.histories !== undefined ? caiTools(data, names)
            : Array.isArray(data.data_visible) ? ooba(data, names)
                : Array.isArray(data.messages) ? agnai(data, names)
                    : data.type === 'risuChat' ? risu(data, names)
                        : null;
    return chats ? chats.map(messages => ({ header: null, messages })) : { error: 'Not a chat of a known program.' };
}
