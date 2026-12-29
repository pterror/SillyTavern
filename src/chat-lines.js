/**
 * The line a tab is at, as `MessagesView` (`packages/features/chats/protocol.ts`): read in stretches that are kept until
 * something in them changes, so that a change costs what it changed and not the line's length.
 */
import { contextKey, kept, keptWhole } from '@st/server-ui';

import { outsideReadings } from '../engine/reads.js';
import { linkSources, linksIn } from './chat-links.js';
import { tabChat } from './chat-request.js';
import { peopleShown } from './chats-shown.js';
import { authorshipOfStored } from './message-authorship.js';
import { MESSAGE_COUNTS_EVENT, countsOf, lastCountingOf } from './message-count-service.js';
import { greetingKey } from './message-counts.js';
import { macrosIn, scopeMacroValues } from './message-macros.js';
import { triggersBy, triggersIn } from './message-triggers.js';
import { presentAt } from './present.js';
import { parseTimestamp } from './timestamps.js';
import { ReadCache } from './read-cache.js';
import { idIn } from './settings-reads.js';
import { getStringHash } from './hash-utils.js';
import { tokenCountText } from './token-count-text.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('./user-stores.js').UserStore} UserStore
 * @typedef {import('@st/chats/protocol').Message} Message
 * @typedef {import('@st/chats/protocol').KeptMessage} KeptMessage
 * @typedef {import('@st/chats/protocol').Notes} Notes
 */

/**
 * The messages from one end of a block up to the next, or up to the line's start. `above`: the message before them.
 * `counted`: what tokens are counted of.
 * @typedef {object} Stretch
 * @property {bigint} end
 * @property {bigint | null} above
 * @property {string} hash
 * @property {{ key: string, hash: string, message: KeptMessage }[]} messages
 * @property {{ node_id: string, text: string }[]} counted
 * @property {bigint[]} speakers
 * @property {import('./message-macros.js').DisplayedMacros[]} macros
 * @property {string[]} ids of `messages`
 * @property {import('./message-triggers.js').Triggers} triggers what its replies record, of messages above it too
 */

/** @typedef {{ value: import('@st/chats/protocol').Triggers, hash: string } | null} Triggered null: no word in a stretch set anything off */

/** @typedef {{ notes: Notes, hash: string, counting: string | null, counted: Stretch['counted'], since: number }} Noted */

/**
 * What notes depend on besides a stretch. `key` stands for the rest.
 * @typedef {{ key: string, counting: import('./message-count-service.js').Counting | null, links: import('./chat-links.js').LinkSources }} NoteSources
 */

const FIRST_PART = 30;
const KEPT_STRETCHES = 2048;
// A count that didn't come by then failed, and is asked for again.
const COUNTS_WITHIN_MS = 60_000;

/**
 * Whether a block ends at the message: about one in 32 does. It depends on the id alone, so blocks stay where they are
 * when messages are added or taken away before or after them.
 * @param {bigint} id
 */
const isBlockEnd = id => BigInt.asUintN(64, id * 11400714819323198485n) >> 59n === 0n;

/**
 * @param {Record<string, any>} m a message or swipe as `ChatEngine` gives it
 * @returns {Message}
 */
export function messageOf(m) {
    const extra = { ...m.extra };
    const { activations, bookmarks = [] } = extra;
    for (const key of ['activations', 'bookmark_link', 'bookmarks', 'branches', 'generated']) delete extra[key];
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
        date: m.written ?? (parseTimestamp(m.send_date) || null),
        index: m.sibling_index ?? 0,
        count: m.sibling_count ?? 1,
        bookmarks,
        ...(activations ? { entriesUsed: Array.isArray(activations.entries) ? activations.entries.length : 0 } : {}),
        ...(m.damaged ? { damaged: /** @type {const} */ (true) } : {}),
        ...(Object.keys(authorship).length ? { authorship: /** @type {any} */ (authorship) } : {}),
        extra,
    };
}

/**
 * @param {import('./present.js').Person[]} people
 * @returns {import('@st/chats/protocol').Present[]}
 */
export const presentOf = people => people.map(({ id, avatar, name, muted }) => ({ id: String(id), avatar, name: /** @type {any} */ (name), muted }));

/**
 * @param {Record<string, any>} m
 * @param {Map<bigint, { name: string }>} speakers
 * @returns {KeptMessage}
 */
function keptMessage(m, speakers) {
    const { name, ...message } = messageOf(m);
    for (const key of ['token_count', 'token_count_hash', 'token_count_key', 'token_count_waiting']) delete message.extra[key];
    const speaker = idIn(m.speaker);
    return speaker !== null && speakers.get(speaker)?.name === name ? message : { ...message, name };
}

/**
 * @param {Stretch} stretch
 * @param {Stretch[]} by those whose replies say what set entries off in it, the lowest in the line first
 * @returns {Triggered}
 */
function triggeredIn({ ids, messages }, by) {
    /** @type {string[]} */
    const replies = [];
    const placeOf = (/** @type {string} */ reply) => (replies.includes(reply) ? replies.indexOf(reply) : replies.push(reply) - 1);
    /** @type {import('@st/chats/protocol').Triggers['words']} */
    const words = {};
    for (const [i, id] of ids.entries()) {
        const found = triggersIn(messages[i].message.text, by.flatMap(({ triggers }) => triggers.get(id) ?? []));
        if (found.length) words[i] = found.map(({ from, to, reply, entries }) => [from, to, placeOf(reply), entries]);
    }
    if (!replies.length) return null;
    const value = { replies, words };
    return { value, hash: contextKey(value) };
}

/** The lines of one user's chats. */
class Lines {
    #store;
    #reads;
    /** @type {WeakMap<Stretch, { below: Stretch[], triggered: Triggered }>} as in the last line read through it */
    #triggered = new WeakMap();
    /** @type {Set<Noted>} with counts still to come */
    #waiting = new Set();

    /** @param {UserStore} store */
    constructor(store) {
        this.#store = store;
        this.#reads = new ReadCache(store.lib.store, KEPT_STRETCHES);
        store.events.on(MESSAGE_COUNTS_EVENT, (/** @type {import('./message-count-service.js').PushedCount[]} */ counts) => this.#counted(counts));
    }

    /**
     * @param {bigint} tree
     * @param {bigint} end
     * @returns {Promise<Stretch | null>} null if `end` was deleted since it was read; what read it is then read again
     */
    stretch(tree, end) {
        return this.#reads.get(`stretch ${end}`, async () => {
            const { chats, people, lib } = this.#store;
            if ((await chats.stored([end])).size === 0) return null;
            /** @type {bigint[]} */
            let ids = [];
            let from = -1;
            for (let limit = 64; from < 0; limit *= 4) {
                ids = await lib.store.chatQuery('pathEnd', { at: end, limit });
                from = ids.findLastIndex((id, i) => i < ids.length - 1 && isBlockEnd(id));
                if (ids.length < limit) break;
            }
            const above = from < 0 ? null : ids[from];
            const own = ids.slice(from + 1);
            const { messages } = await chats.sent(tree, own);
            const speakers = await people.speakers([...new Set(messages.flatMap(m => idIn(m.speaker) ?? []))], { shown: true });
            const entities = messages.map((m, i) => {
                const message = keptMessage(m, speakers);
                return { key: `message:${own[i]}`, hash: contextKey(message), message };
            });
            return {
                end, above, messages: entities,
                hash: contextKey(entities.flatMap(({ key, hash }) => [key, hash])),
                counted: messages.map(m => ({ node_id: m.node_id, text: tokenCountText(m.extra, m.mes) })),
                speakers: [...speakers.keys()],
                macros: macrosIn(messages),
                ids: messages.map(m => m.node_id),
                triggers: triggersBy(messages),
            };
        });
    }

    /**
     * @param {Stretch} stretch
     * @param {NoteSources} sources
     * @returns {Promise<Noted>}
     */
    async notes(stretch, sources) {
        const key = `notes ${sources.key} ${stretch.end} ${stretch.hash}`;
        const load = () => this.noted(stretch.counted, stretch.messages.map(({ message }) => message.text), sources);
        const noted = await this.#reads.get(key, load);
        const isLate = this.#waiting.has(noted) && Date.now() - noted.since > COUNTS_WITHIN_MS;
        if (!isLate) return noted;
        this.#waiting.delete(noted);
        this.#reads.forget(key);
        return this.#reads.get(key, load);
    }

    /**
     * Finds the words that set entries off in one stretch of a line after another, from the line's end up. A stretch is
     * looked through again only when it or one below whose replies had messages of it is another.
     * @returns {(stretch: Stretch) => Triggered}
     */
    triggersUp() {
        /** @type {{ stretch: Stretch, left: Set<string> }[]} the lowest first; `left`: messages its replies had that are further up */
        let reaching = [];
        return stretch => {
            const own = new Set(stretch.ids);
            /** @type {Stretch[]} */
            const below = [];
            for (const { stretch: lower, left } of reaching) {
                const size = left.size;
                for (const id of left) if (own.has(id)) left.delete(id);
                if (left.size < size) below.push(lower);
            }
            reaching = [...reaching, { stretch, left: new Set([...stretch.triggers.keys()].filter(id => !own.has(id))) }].filter(({ left }) => left.size > 0);
            const known = this.#triggered.get(stretch);
            if (known && known.below.length === below.length && known.below.every((lower, i) => lower === below[i])) return known.triggered;
            const triggered = triggeredIn(stretch, [...below, stretch]);
            this.#triggered.set(stretch, { below, triggered });
            return triggered;
        };
    }

    /**
     * @param {Stretch['counted']} counted
     * @param {string[]} texts
     * @param {NoteSources} sources
     * @returns {Promise<Noted>}
     */
    async noted(counted, texts, { counting, links: linkedTo }) {
        const { links, entries } = await linksIn(this.#store, linkedTo, texts);
        const linked = links.flatMap((of, i) => (of.length ? [[i, of]] : []));
        /** @type {Noted} */
        const noted = {
            notes: { tokens: counting === null ? [] : counted.map(() => null), ...(linked.length ? { links: Object.fromEntries(linked), entries } : {}) },
            hash: '', counting: counting?.key ?? null, counted, since: Date.now(),
        };
        if (counting !== null) {
            this.#waiting.add(noted);
            // Counts are told of by an event, not by the change to the store that keeps them.
            const known = await outsideReadings(() => countsOf(this.#store, counting, counted));
            this.#fill(noted, i => known[i]);
        }
        noted.hash = contextKey(noted.notes);
        return noted;
    }

    /**
     * @param {Noted} noted
     * @param {(i: number) => number | null | undefined} countOf
     */
    #fill(noted, countOf) {
        const tokens = noted.notes.tokens.map((count, i) => count ?? countOf(i) ?? null);
        if (!tokens.includes(null)) this.#waiting.delete(noted);
        noted.notes = { ...noted.notes, tokens };
        noted.hash = contextKey(noted.notes);
    }

    /** @param {import('./message-count-service.js').PushedCount[]} counts */
    #counted(counts) {
        const byMessage = Map.groupBy(counts, count => count.node_id);
        for (const noted of this.#waiting) {
            this.#fill(noted, i => {
                const { node_id, text } = noted.counted[i];
                return byMessage.get(node_id)?.find(({ key, hash }) => key === noted.counting && hash === getStringHash(text))?.count;
            });
        }
    }
}

/** @type {WeakMap<object, Lines>} */
const linesOf = new WeakMap();

/**
 * @param {UserStore} store
 * @returns {Lines}
 */
function linesIn(store) {
    const lines = linesOf.get(store.lib.store) ?? new Lines(store);
    linesOf.set(store.lib.store, lines);
    return lines;
}

/** @param {{ key: string, hash: string, message: KeptMessage }} entity */
const messageEntity = ({ key, hash, message }) => kept(key, hash, () => message);

/** @type {WeakMap<object, number>} how many messages a value has */
const lengths = new WeakMap();

/**
 * @param {import('@st/server-ui').ViewContext} context
 * @param {any} before as for `Reads.messages` (`packages/features/chats/server.ts`)
 * @param {(user: import('@st/server-ui').User, things: string[]) => Promise<import('@st/protocol/name-styles').NameStyles>} nameStylesFor
 */
export async function* tabLine(context, before, nameStylesFor) {
    const chat = await tabChat(context);
    if (!chat) {
        yield null;
        return;
    }
    const { store, tree } = chat;
    const { chats, lib, people } = store;
    const lines = linesIn(store);
    const actor = chat.session.reader();
    const lands = await chats.landingId(tree, actor);
    const point = { tree, at: lands };
    const [counting, links, present] = await Promise.all([lastCountingOf(chat), linkSources(chat, point), presentAt(lib, point, { shown: true })]);
    const sources = { counting, links, key: contextKey([counting?.key ?? null, links.books.map(String), links.defaults]) };

    /**
     * @param {{ speakers: bigint[], macros: import('./message-macros.js').DisplayedMacros[], entries: string[] }} shown
     */
    const around = async ({ speakers, macros, entries }) => {
        const ids = [...new Set([...speakers, ...present.people.map(person => person.id)])];
        const [known, shownPeople] = await Promise.all([people.speakers(ids, { shown: true }), peopleShown(lib, ids)]);
        const [values, nameStyles] = await Promise.all([
            scopeMacroValues(chat.directories, { chat, point }, macros),
            nameStylesFor(context.user, [...new Set([...known.keys()].map(String).concat(entries))]),
        ]);
        return {
            history: String(tree), present: presentOf(present.people), macros: values, nameStyles,
            speakers: Object.fromEntries([...known].map(([id, { avatar, name }]) => [String(id), { avatar, name, picture: shownPeople.get(id)?.picture ?? null }])),
        };
    };

    if (lands === null) {
        const { swipes: [greeting], default_index: index, total } = await chats.firstMessageSwipes({ tree, actor, range: { limit: 1 } });
        /** @type {Record<string, any>[]} */
        const shown = greeting ? [{ ...greeting, sibling_index: index, sibling_count: total }] : [];
        const speakers = shown.flatMap(m => idIn(m.speaker) ?? []);
        const known = await people.speakers(speakers, { shown: true });
        const counted = shown.map(m => ({ node_id: m.node_id ?? greetingKey(m.greeting), text: tokenCountText(m.extra, m.mes) }));
        const { notes } = await lines.noted(counted, shown.map(m => m.mes ?? ''), sources);
        yield {
            ...await around({ speakers, macros: macrosIn(shown), entries: Object.keys(notes.entries ?? {}) }),
            at: null, more: false, blocks: [], end: shown.map(m => keptMessage(m, known)), notes: { blocks: [], end: notes },
            triggers: { blocks: [], end: null },
        };
        return;
    }

    /** @type {{ stretch: Stretch, noted: Noted, triggered: Triggered }[]} the last first */
    const read = [];
    const triggeredAt = lines.triggersUp();
    let length = 0;
    /** @type {bigint | null} */
    let next = lands;
    const [at] = await chats.externalIds([lands]);
    let least = Math.max(FIRST_PART, before?.history === String(tree) ? lengths.get(before) ?? 0 : 0);
    do {
        while (next !== null && length < least) {
            const stretch = await lines.stretch(tree, next);
            if (stretch === null) {
                if (read.length === 0) throw new Error('The line changed while it was read');
                return;
            }
            read.push({ stretch, noted: await lines.notes(stretch, sources), triggered: triggeredAt(stretch) });
            length += stretch.messages.length;
            next = stretch.above;
        }
        const shown = read.toReversed();
        const last = isBlockEnd(lands) ? null : /** @type {typeof read[number]} */ (shown.pop());
        const blocks = shown.map(({ stretch, noted, triggered }) => ({
            block: keptWhole(`messages:${stretch.end}`, stretch.hash, () => ({ messages: stretch.messages.map(messageEntity) })),
            notes: kept(`notes:${sources.key}:${stretch.end}`, noted.hash, () => noted.notes),
            // Named by what it says: lines that share the block may have other replies below it.
            triggers: triggered && kept(`triggers:${triggered.hash}`, triggered.hash, () => triggered.value),
        }));
        const value = {
            ...await around({
                speakers: read.flatMap(({ stretch }) => stretch.speakers),
                macros: read.flatMap(({ stretch }) => stretch.macros),
                entries: read.flatMap(({ noted }) => Object.keys(noted.notes.entries ?? {})),
            }),
            at, more: next !== null,
            blocks: blocks.map(({ block }) => block),
            end: last?.stretch.messages.map(messageEntity) ?? [],
            notes: { blocks: blocks.map(({ notes }) => notes), end: last?.noted.notes ?? { tokens: [] } },
            triggers: { blocks: blocks.map(({ triggers }) => triggers), end: last?.triggered?.value ?? null },
        };
        lengths.set(value, length);
        yield value;
        least = 2 * length;
    } while (next !== null);
}
