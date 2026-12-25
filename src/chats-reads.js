/**
 * What pages read of chats (`packages/features/chats`): parts of lines, what points hold, who is and was there.
 */
import { endDraft } from './chat-drafts.js';
import { chatLinks } from './chat-links.js';
import { pointOfReply, tabChat } from './chat-request.js';
import { heldValue } from './chat-engine.js';
import { linkedLorebook } from './held.js';
import { FIELD, HISTORY_PICTURE_FIELD, TYPE } from './library-codes.js';
import { draftWithMacros, sentMacroValues } from './message-macros.js';
import { authorshipOfStored } from './message-authorship.js';
import { countInChat } from './message-count-service.js';
import { messageEdits } from './message-edits.js';
import { pointOfTab } from './message-writer.js';
import { presentAt } from './present.js';
import { idIn } from './settings-reads.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('./held.js').Point} Point
 * @typedef {import('@st/chats/protocol').Message} Message
 * @typedef {import('@st/chats/protocol').Messages} Messages
 */

const NAMED = Object.freeze({ fields: [FIELD.name], lists: [] });

/**
 * @param {ChatContext} chat
 * @param {string | null | undefined} at a message; null: the start; undefined: where the tab is
 * @returns {Promise<Point | null>} null without such a message
 */
export async function pointNamed(chat, at) {
    if (at === undefined) return pointOfTab(chat);
    const point = await pointOfReply(chat, { nodeId: at });
    return at !== null && point.at === null ? null : point;
}

/**
 * @param {Record<string, any>} m a message or swipe as `ChatEngine` gives it
 * @returns {Message}
 */
function messageOf(m) {
    const extra = { ...m.extra };
    const { activations, branches = [] } = extra;
    for (const key of ['activations', 'bookmark_link', 'branches', 'generated']) delete extra[key];
    const authorship = authorshipOfStored(m);
    const isNobodys = extra.type === 'narrator' || extra.type === 'comment' || Array.isArray(extra.tool_invocations);
    return {
        message: m.node_id ?? null,
        ...(m.node_id == null && m.greeting ? { greeting: { speaker: m.greeting.speaker, id: m.greeting.id } } : {}),
        speaker: String(m.speaker ?? 'unknown'),
        name: /** @type {any} */ (m.name ?? ''),
        role: m.is_user ? 'user' : isNobodys ? 'system' : 'assistant',
        hidden: !!m.is_system,
        text: m.mes ?? '',
        ...(m.title ? { title: m.title } : {}),
        date: m.written ?? m.send_date ?? null,
        index: m.sibling_index ?? 0,
        count: m.sibling_count ?? 1,
        bookmarks: branches,
        activated: activations !== undefined,
        ...(m.damaged ? { damaged: /** @type {const} */ (true) } : {}),
        ...(Object.keys(authorship).length ? { authorship: /** @type {any} */ (authorship) } : {}),
        extra,
    };
}

/**
 * @param {import('./present.js').Person[]} people
 * @returns {import('@st/chats/protocol').Present[]}
 */
const presentOf = people => people.map(({ id, avatar, name, muted }) => ({ id: String(id), avatar, name: /** @type {any} */ (name), muted }));

/**
 * @param {{
 *   nameStylesFor: (user: import('@st/server-ui').User, things: string[]) => Promise<import('@st/protocol/name-styles').NameStyles>,
 * }} o
 * @returns {import('@st/chats/server').Reads}
 */
export function chatReads({ nameStylesFor }) {
    /**
     * Messages with what a page needs to draw them.
     * @param {import('@st/server-ui').User} user
     * @param {ChatContext} chat
     * @param {Record<string, any>[]} messages last first; their `extra` is changed
     * @param {Point} point where their texts' names are looked up
     * @returns {Promise<Messages>}
     */
    async function drawn(user, chat, messages, point) {
        const speakers = await chat.store.people.speakers([...new Set(messages.flatMap(m => idIn(m.speaker) ?? []))], { shown: true });
        await countInChat(chat, { messages });
        const [macros, links] = await Promise.all([
            sentMacroValues(chat.directories, { chat, point }, messages),
            chatLinks(chat, messages, point),
        ]);
        const nameStyles = await nameStylesFor(user, [...speakers.keys(), ...Object.keys(links.entries)].map(String));
        return {
            messages: messages.map(messageOf),
            speakers: Object.fromEntries([...speakers].map(([id, { avatar, name }]) => [String(id), { avatar, name: /** @type {any} */ (name) }])),
            ...(macros ? { macros } : {}),
            links,
            nameStyles,
        };
    }

    /**
     * @param {ChatContext} chat
     * @param {string} at
     * @param {string | undefined} before
     * @param {number} limit
     * @returns {Promise<{ messages: Record<string, any>[], next: string | null } | null>} last first; null without such a
     *   message, or when `before` isn't on its line
     */
    async function part({ store: { chats }, tree }, at, before, limit) {
        const ids = await chats.pathIds(tree, at);
        if (!ids) return null;
        const [below] = before === undefined ? [undefined] : await chats.messageIds([before]);
        const end = below === undefined ? ids.length : below === null ? -1 : ids.indexOf(below);
        if (end < 0) return null;
        const from = Math.max(0, end - limit);
        const { messages } = await chats.sent(tree, ids.slice(from, end));
        return { messages: messages.reverse(), next: from > 0 ? /** @type {string} */ (messages.at(-1)?.node_id) : null };
    }

    return {
        async line(context, limit) {
            const chat = await tabChat(context);
            if (!chat) return null;
            const { store: { chats, lib }, tree, session } = chat;
            const actor = session.reader();
            const at = await chats.landingOf(tree, actor);
            /** @type {Record<string, any>[]} */
            let messages = [];
            let more = false;
            if (at === null) {
                const { swipes: [greeting], default_index: index, total } = await chats.firstMessageSwipes({ tree, actor, range: { limit: 1 } });
                if (greeting) messages = [{ ...greeting, sibling_index: index, sibling_count: total }];
            } else {
                const read = /** @type {NonNullable<Awaited<ReturnType<typeof part>>>} */ (await part(chat, at, undefined, limit));
                messages = read.messages;
                more = read.next !== null;
            }
            const point = /** @type {Point} */ (await pointNamed(chat, at));
            const [shown, present, draft] = await Promise.all([
                drawn(context.user, chat, messages, point),
                presentAt(lib, point, { shown: true }),
                endDraft(chat).then(typed => draftWithMacros(chat, typed)),
            ]);
            return {
                history: String(tree), at, more, present: presentOf(present.people),
                draft: draft ? { owner: draft.owner, text: draft.text, ...(draft.macro_values ? { macros: draft.macro_values } : {}) } : null,
                ...shown,
            };
        },

        async edits(context) {
            const chat = await tabChat(context);
            return chat ? Object.fromEntries(Object.entries(await messageEdits(chat)).map(([message, { text }]) => [message, text])) : {};
        },

        async read(context, { history, at, before, limit }) {
            const chat = await chatApart(context, history);
            const read = chat && await part(chat, at, before, limit);
            return read && { ...await drawn(context.user, chat, read.messages, await pointOfReply(chat, { nodeId: at })), next: read.next };
        },

        async near(context, { history, of }) {
            const chat = await chatApart(context, history);
            if (!chat) return null;
            const near = await chat.store.chats.nearSiblings({ tree: chat.tree, of: of.map(greetingOrNode), actor: chat.session.reader() });
            const lines = near.flatMap(sides => [sides?.before, sides?.after]).filter(line => line != null);
            const shown = await drawn(context.user, chat, lines.flat(), { tree: chat.tree, at: null });
            let next = 0;
            const take = (/** @type {Record<string, any>[] | null} */ line) => line && shown.messages.slice(next, next += line.length);
            return { ...shown, messages: [], near: near.map(sides => sides && { before: take(sides.before), after: take(sides.after) }) };
        },

        async held(context, { history, at, keys, prefix = '' }) {
            const chat = await chatApart(context, history);
            const point = chat && await pointNamed(chat, at);
            if (!chat || !point) return null;
            const { chats, lib } = chat.store;
            const asked = keys === undefined ? { prefix } : { keys };
            const stated = /** @type {import('./held.js').Stated[]} */ (await lib.store.chatQuery('stated', { ...(point.at === null ? { tree: point.tree } : point), ...asked })).filter(each => each.json !== null);
            const saying = [...new Set(stated.map(each => each.message).filter(id => id !== null))];
            const names = new Map((await chats.externalIds(saying)).map((name, i) => [saying[i], name]));
            return stated.map(({ field, json, message }) => ({
                key: field, value: linkedLorebook(json) === null ? heldValue(/** @type {string} */ (json)) : true,
                at: message === null ? null : names.get(message) ?? null,
            }));
        },

        async present(context, { history, at }) {
            const chat = await chatApart(context, history);
            const point = chat && await pointNamed(chat, at);
            return point && presentOf((await presentAt(chat.store.lib, point, { shown: true })).people);
        },

        async who(context, { history, at }) {
            const chat = await chatApart(context, history);
            const point = chat && await pointNamed(chat, at);
            if (!chat || !point) return null;
            const { lib, people } = chat.store;
            const { characters } = /** @type {{ characters: { character: bigint, played: boolean }[] }} */ (await lib.store.chatQuery('who', point.at === null ? { tree: point.tree } : point));
            const [speakers, present] = await Promise.all([people.speakers(characters.map(each => each.character), { shown: true }), presentAt(lib, point, { shown: true })]);
            const there = new Set(present.people.map(person => person.id));
            return characters.flatMap(({ character, played }) => {
                const speaker = speakers.get(character);
                return speaker ? [{ id: String(character), avatar: speaker.avatar, name: /** @type {any} */ (speaker.name), played, present: there.has(character) }] : [];
            });
        },

        async of({ user }, { character, before, limit }) {
            const { chats, lib } = await storeOf(user);
            const rows = /** @type {any[]} */ (await lib.store.chatQuery('characterChats', { character: BigInt(character), limit, ...(before === undefined ? {} : { before: JSON.parse(before, revived) }) }));
            const at = await chats.externalIds(rows.flatMap(row => row.at ?? []));
            const marks = rows.flatMap(row => row.bookmark ?? []);
            const bookmarks = marks.length ? await lib.store.chatQuery('bookmarks', { ids: marks }) : [];
            const next = rows.length < limit ? null : JSON.stringify(rows.at(-1).cursor, replaced);
            return {
                chats: rows.map(row => ({
                    history: String(row.history), at: row.at === null ? null : /** @type {string} */ (at.shift()),
                    bookmark: row.bookmark === null ? null : bookmarks.shift()?.name ?? null, played: row.played, last: Number(row.activity) || null,
                })),
                next,
            };
        },

        async info({ user }, { histories, fields }) {
            const store = await storeOf(user);
            const { lib } = store;
            const ids = histories.map(BigInt);
            const found = await lib.entities(ids, { ...NAMED, fields: [...NAMED.fields, HISTORY_PICTURE_FIELD] });
            const tags = fields.includes('tags') ? await lib.tags.tagIdsFor(ids) : {};
            const textOf = (/** @type {any} */ entity, /** @type {number} */ field) => entity.values.find((/** @type {any} */ v) => v.field === field)?.text || null;
            const entries = await Promise.all(ids.map(async (id, i) => {
                const entity = found[i];
                if (!entity || entity.damaged || entity.type !== TYPE.history || entity.binned) return [];
                /** @type {import('@st/chats/protocol').Info} */
                const info = {};
                if (fields.includes('name')) info.name = textOf(entity, FIELD.name);
                if (fields.includes('picture')) info.picture = textOf(entity, HISTORY_PICTURE_FIELD);
                if (fields.includes('favorite')) info.favorite = !!entity.fav;
                if (fields.includes('tags')) info.tags = tags[String(id)] ?? [];
                if (fields.includes('present')) info.present = presentOf((await presentAt(lib, { tree: id, at: null }, { shown: true })).people);
                return [[String(id), info]];
            }));
            return Object.fromEntries(entries.flat());
        },

        async lines(context, { history, search, after, scan, limit, bookmarksOnly }) {
            const chat = await chatApart(context, history);
            if (!chat) return null;
            const page = await chat.store.chats.searchChatList({ tree: chat.tree, search, after, scanCursor: scan, limit, bookmarksOnly });
            return {
                lines: page.rows.map(row => ({
                    kind: row.kind, at: row.at,
                    bookmark: row.bookmark === null ? null : { id: row.bookmark, name: /** @type {any} */ (row.name ?? '') },
                    split: row.split && { message: row.split.node_id, number: row.split.number },
                    others: row.others, messages: row.message_count, text: /** @type {any} */ (row.last_mes), last: row.last_activity,
                })),
                next: page.more && page.next !== undefined ? page.next : null, scan: page.scanCursor ?? null, exact: page.exact,
            };
        },
    };
}

/**
 * A chat as no tab in particular sees it.
 * @param {import('@st/server-ui').QueryContext} context
 * @param {string} history
 */
const chatApart = ({ user }, history) => tabChat({ user, session: 'none', actsFor: 'none', device: null, chat: null }, history);

/** @param {import('@st/server-ui').User} user */
const storeOf = user => userStore(/** @type {any} */ (user.directories), user.handle);

/**
 * @param {import('@st/chats/protocol').Reached} reached
 * @returns {{ node_id: string } | { greeting: import('./chat-engine.js').GreetingRef }}
 */
export const greetingOrNode = reached => ('message' in reached ? { node_id: reached.message } : { greeting: { card: BigInt(reached.greeting.speaker), id: reached.greeting.id } });

// A cursor of the engine's as text: its big integers are written `"n:<digits>"`.
const replaced = (/** @type {string} */ _, /** @type {unknown} */ value) => (typeof value === 'bigint' ? `n:${value}` : value);
const revived = (/** @type {string} */ _, /** @type {unknown} */ value) => (typeof value === 'string' && /^n:\d+$/.test(value) ? BigInt(value.slice(2)) : value);
