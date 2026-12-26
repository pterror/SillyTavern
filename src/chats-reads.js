/**
 * What pages read of chats (`packages/features/chats`): parts of lines, what points hold, who is and was there.
 */
import { stylesOfNotes } from './card-styles.js';
import { endDraft } from './chat-drafts.js';
import { messageOf, presentOf, tabLine } from './chat-lines.js';
import { chatLinks } from './chat-links.js';
import { chatSettings, pointOfReply, tabChat } from './chat-request.js';
import { heldValue } from './chat-engine.js';
import { FACT, LOREBOOK, PRESENT, TIMED, linkedLorebook, statementKey } from './held.js';
import { ENTRY_TITLE_FIELD, FIELD, TYPE } from './library-codes.js';
import { draftWithMacros, sentMacroValues } from './message-macros.js';
import { countInChat } from './message-count-service.js';
import { pointOfTab } from './message-writer.js';
import { presentAt } from './present.js';
import { idIn, resolveSettingsFor } from './settings-reads.js';
import { descriptionsOf } from './state-descriptions.js';
import { ALWAYS_ALLOW_CUSTOM_CSS, EXTERNAL_MEDIA_ALLOWED_OVERRIDES, EXTERNAL_MEDIA_FORBIDDEN_OVERRIDES, FORBID_EXTERNAL_MEDIA } from '../public/scripts/settings.js';
import { messageEdits } from './unfinished-edits.js';
import { userStore } from './user-stores.js';
import { filesWaiting } from './waiting-files.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('./held.js').Point} Point
 * @typedef {import('@st/chats/protocol').Messages} Messages
 */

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
        messages: (context, before) => tabLine(context, before, nameStylesFor),

        async box(context) {
            const chat = await tabChat(context);
            const draft = chat && await draftWithMacros(chat, await endDraft(chat));
            return chat && draft ? {
                history: String(chat.tree), owner: draft.owner, text: draft.text, files: await filesWaiting(chat.store.lib, chat.tree, draft.owner),
                ...(draft.macro_values ? { macros: draft.macro_values } : {}),
            } : null;
        },

        async edits(context) {
            const chat = await tabChat(context);
            if (!chat) return {};
            const edits = await messageEdits(chat.store.lib, chat.tree);
            return Object.fromEntries(Object.entries(edits).map(([message, { text }]) => [message, text]));
        },

        async changes(context) {
            const chat = await tabChat(context);
            if (!chat) return null;
            const changes = await lineChanges(chat);
            const about = await thingsOf(chat.store.lib, [...new Set(changes.flatMap(({ key, value }) => {
                const persona = key === PERSONA_KEY ? /** @type {any} */ (value)?.value : null;
                return typeof persona === 'string' ? [key, `${PRESENT}${persona}`] : [key];
            }))]);
            return { history: String(chat.tree), changes, about };
        },

        async cardStyles(context) {
            const chat = await tabChat(context);
            if (!chat) return null;
            const { lib } = chat.store;
            const point = await pointOfTab(chat);
            const { people } = await presentAt(lib, point, { shown: true });
            const ids = people.map(person => person.id);
            const [settings, chosen, cards] = await Promise.all([
                chatSettings(chat, point),
                lib.entities(ids, { fields: [FIELD.allow_global_styles], lists: [] }),
                lib.cardsWith(ids, ['creator_notes'], { shown: true }),
            ]);
            const asked = [ALWAYS_ALLOW_CUSTOM_CSS, FORBID_EXTERNAL_MEDIA, EXTERNAL_MEDIA_ALLOWED_OVERRIDES, EXTERNAL_MEDIA_FORBIDDEN_OVERRIDES].map(({ name }) => name);
            const resolved = resolveSettingsFor(chat.directories, settings, asked);
            const [always, blocked, allowedFor, blockedFor] = asked.map(name => resolved[name]?.value);
            const has = (/** @type {unknown} */ list, /** @type {string} */ avatar) => Array.isArray(list) && list.map(String).includes(avatar);
            const css = people.map(({ avatar }, i) => {
                const json = chosen[i]?.values.find(value => value.field === FIELD.allow_global_styles)?.json;
                // The setting applies to those the user hasn't chosen for.
                if (json === undefined ? always !== true : JSON.parse(json) !== true) return '';
                const mediaAllowed = !has(blockedFor, avatar) && (has(allowedFor, avatar) || blocked === false);
                return stylesOfNotes(String(cards[i]?.card.data?.creator_notes ?? ''), { mediaAllowed });
            });
            return { css: css.filter(each => each !== '').join('\n') };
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
                key: field, value: shownValue(/** @type {string} */ (json)),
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
            const { chats } = await storeOf(user);
            const { rows, next } = await chats.ends({ of: { character: BigInt(character) }, before, limit });
            return { states: rows.map(listed), next };
        },

        async last({ user }, { character }) {
            const store = await storeOf(user);
            const id = BigInt(character);
            const alone = await lastAlone(store, id);
            const { rows } = alone === null
                ? await store.chats.ends({ of: { character: id }, limit: 1 })
                : { rows: await store.chats.rowsAt([alone]) };
            return rows.length ? listed(rows[0]) : null;
        },

        async info({ user }, { states, fields }) {
            const store = await storeOf(user);
            const { chats, lib } = store;
            const trees = states.map(({ history }) => BigInt(history));
            const entities = await lib.entities([...new Set(trees)], { fields: [], lists: [] });
            const there = new Set(
                entities.flatMap((e) => (e && !e.damaged && e.type === TYPE.history && !e.binned ? [e.id] : [])),
            );
            const ids = await chats.messageIds(states.map(({ at }) => at ?? ''));
            const stored = await chats.stored(ids.filter((id) => id !== null));
            const points = states.map(({ at }, i) => {
                const id = ids[i];
                const isThere =
                    there.has(trees[i]) && (at === null || (id !== null && stored.get(id)?.owner === trees[i]));
                return isThere ? { tree: trees[i], at: at === null ? null : id } : null;
            });
            const found = points.filter((point) => point !== null);
            const descriptions = await descriptionsOf(store, found);
            return Promise.all(
                points.map(async (point) => {
                    if (point === null) return null;
                    const {
                        name = null,
                        picture = null,
                        favorite = false,
                        tags = [],
                    } = descriptions[found.indexOf(point)];
                    /** @type {import('@st/chats/protocol').Info} */
                    const info = {};
                    if (fields.includes('name')) info.name = /** @type {any} */ (name);
                    if (fields.includes('picture')) info.picture = picture;
                    if (fields.includes('favorite')) info.favorite = favorite;
                    if (fields.includes('tags')) info.tags = tags;
                    if (fields.includes('present'))
                        info.present = presentOf((await presentAt(lib, point, { shown: true })).people);
                    return info;
                }),
            );
        },

        async lines(context, { history, line, search, after, scan, limit, bookmarksOnly }) {
            if (history === undefined) {
                const { chats } = await storeOf(context.user);
                const isListed = search.trim() === '' && !bookmarksOnly;
                const { rows, next } = isListed
                    ? await chats.ends({ before: after, limit })
                    : await chats.searchAll({ search, after, limit, bookmarksOnly });
                return { lines: rows.map(listed), next, scan: null, exact: true };
            }
            const chat = await chatApart(context, history);
            if (!chat) return null;
            const {
                store: { chats },
                tree,
            } = chat;
            const at = line === undefined ? null : (await chats.messageOf(tree, line))?.id;
            if (at === undefined) return null;
            const page = await chats.searchEnds({
                tree,
                through: at === null ? undefined : await chats.lineFirst(tree, at),
                search,
                after,
                scanCursor: scan,
                limit,
                bookmarksOnly,
            });
            return {
                lines: page.rows.map(listed),
                next: page.more && page.next !== undefined ? page.next : null,
                scan: page.scanCursor ?? null,
                exact: page.exact,
            };
        },
    };
}

/** @param {string} json as stored */
const shownValue = json => (linkedLorebook(json) === null ? heldValue(json) : true);

const PERSONA_KEY = statementKey({ set: { key: 'name', equals: 'persona' }, aspect: 'value', value: null });

/**
 * @param {string} key a held key
 * @returns {bigint | null} the id of the thing it is about
 */
function thingOf(key) {
    const prefix = [PRESENT, LOREBOOK, FACT, TIMED].find(each => key.startsWith(each));
    if (prefix === undefined) return null;
    const parts = key.slice(prefix.length).split(':');
    return idIn(prefix === TIMED ? parts[1] : parts[0]);
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string[]} keys held keys
 * @returns {Promise<Record<string, import('@st/chats/protocol').About>>}
 */
async function thingsOf(lib, keys) {
    const about = keys.flatMap(key => {
        const id = thingOf(key);
        return id === null ? [] : [{ key, id }];
    });
    if (!about.length) return {};
    const things = await lib.entities(about.map(({ id }) => id), { fields: [FIELD.name, ENTRY_TITLE_FIELD], lists: [] });
    return Object.fromEntries(about.map(({ key }, i) => {
        const thing = things[i];
        const field = thing?.type === TYPE.entry ? ENTRY_TITLE_FIELD : FIELD.name;
        const name = thing?.damaged ? null : thing?.values.find(value => value.field === field)?.text ?? null;
        return [key, { name: /** @type {any} */ (name), isGone: !thing || Boolean(thing.binned) }];
    }));
}

/**
 * What the states of the tab's line hold differently from what comes before them.
 * @param {ChatContext} chat
 * @returns {Promise<import('@st/chats/protocol').Change[]>} of each key in the line's order
 */
async function lineChanges(chat) {
    const { store: { chats, lib }, tree } = chat;
    const actor = chat.session.reader();
    let at = await chats.landingId(tree, actor);
    if (at === null) {
        // The greeting shown at a start is a state too, once it is stored.
        const { swipes: [greeting] } = await chats.firstMessageSwipes({ tree, actor, range: { limit: 1 } });
        if (greeting?.node_id != null) [at] = await chats.messageIds([greeting.node_id]);
    }
    const stated = /** @type {import('./held.js').Stated[]} */ (
        await lib.store.chatQuery('stated', { tree, ...(at === null ? {} : { at }), prefix: '', every: true }));
    const names = new Map();
    const saying = [...new Set(stated.flatMap(each => each.message ?? []))];
    for (const [i, name] of (await chats.externalIds(saying)).entries()) names.set(saying[i], name);
    return [...Map.groupBy(stated, each => each.field)].flatMap(([key, nearestFirst]) => {
        /** @type {string | null} */
        let before = null;
        // Only the last change at a state counts, which comes first here.
        const last = nearestFirst.filter(({ message }, i) => i === 0 || nearestFirst[i - 1].message !== message);
        return last.reverse().flatMap(({ json, message }) => {
            if (json === before) return [];
            before = json;
            return [{ at: message === null ? null : names.get(message), key, ...(json === null ? {} : { value: shownValue(json) }) }];
        });
    });
}

/**
 * @param {import('./chat-engine.js').ListRow} row
 * @returns {import('@st/chats/protocol').Listed}
 */
const listed = ({ tree, message, bookmarks, split, others, message_count: messages, time, played }) => ({
    history: String(tree),
    at: message?.node_id ?? null,
    bookmarks: /** @type {any} */ (bookmarks),
    split: split && { message: split.node_id, number: split.number },
    others,
    messages,
    text: /** @type {any} */ (message?.mes ?? null),
    last: time,
    played,
});

/** @typedef {{ point: Point, time: number }} End */

/**
 * The last used end where only `character` is present.
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} character
 * @returns {Promise<Point | null>}
 */
async function lastAlone({ chats: { store }, lib }, character) {
    const PAGE = 64;
    /** @returns {Promise<End | null>} */
    const lastIn = async (/** @type {import('./chat-engine.js').EngineRow} */ latest) => {
        const { tree, split } = latest;
        const group = { tree, ...(split === null ? {} : { split }), character, limit: PAGE };
        /** @type {Pick<import('./chat-engine.js').EngineRow, 'message' | 'time' | 'cursor'>[]} */
        let ends = latest.message === null ? [latest] : await store.chatQuery('endGroup', group);
        while (ends.length) {
            for (const { message, time } of ends) {
                const point = { tree, at: message };
                const { people } = await presentAt(lib, point, { shown: true });
                if (people.length === 1 && people[0].id === character) return { point, time: time ?? 0 };
            }
            if (latest.message === null) break;
            ends = await store.chatQuery('endGroup', { ...group, before: ends[ends.length - 1].cursor });
        }
        return null;
    };
    /** @type {End | null} */
    let last = null;
    /** @type {import('./chat-engine.js').EngineRow[]} */
    let groups = await store.chatQuery('ends', { character, limit: PAGE });
    while (groups.length) {
        for (const group of groups) {
            // Groups come by their latest end, so the rest has none later than this one's.
            if (last !== null && last.time >= (group.time ?? 0)) return last.point;
            const found = await lastIn(group);
            if (found !== null && (last === null || found.time > last.time)) last = found;
        }
        groups = await store.chatQuery('ends', { character, limit: PAGE, before: groups[groups.length - 1].cursor });
    }
    return last?.point ?? null;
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
export const greetingOrNode = (reached) =>
    'message' in reached
        ? { node_id: reached.message }
        : { greeting: { card: BigInt(reached.greeting.speaker), id: reached.greeting.id } };
