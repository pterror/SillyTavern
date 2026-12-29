import { outsideReadings } from '../engine/reads.js';
import { getStringHash } from './hash-utils.js';
import { countingKey, tokenizerStateFor } from './connection-counts.js';
import { openTokenizer } from './endpoints/tokenizers-current.js';
import { extraOf, targetsOf } from './message-counts.js';
import { recoveriesOf } from './backend-asks.js';
import { chatContext, chatSettings } from './chat-request.js';

export const COUNTING_AT_ONCE = 4;
const PUSH_EVERY_MS = 100;
export const MESSAGE_COUNTS_EVENT = 'message-counts';

/**
 * @typedef {object} Counting
 * @property {string} key `countingKey`, and another one after each time the server failed: counts from then can be estimates
 * @property {(text: string) => Promise<number | null>} known cached count, or null if it must be counted
 * @property {(text: string) => Promise<number | null>} count
 * @property {() => Promise<void>} write
 */

/** @typedef {{ count: number, hash: number, key: string } | { waiting: string }} CountRecord */
/** @typedef {{ node_id: string, hash: number, key: string, count: number }} PushedCount */

/**
 * @param {import('./token-count-store.js').StoredCounter} counter
 * @param {string} api
 * @param {string} key
 * @param {() => Promise<void>} write
 * @returns {Counting}
 */
export function countingWith(counter, api, key, write) {
    const asMessage = (/** @type {string} */ text) => [{ content: text }];
    return {
        key,
        known: async text => (text.length === 0 ? 0 : api === 'openai' ? counter.knownChatMessage(asMessage(text)) : counter.knownText(text)),
        count: async text => (text.length === 0 ? 0 : api === 'openai' ? counter.countChatMessage(asMessage(text)) : counter.countText(text)),
        write,
    };
}

export { countingKey } from './connection-counts.js';

/** @typedef {NonNullable<ReturnType<typeof tokenizerStateFor>>} TokenizerState */

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @returns {TokenizerState | null} null without a connection
 */
function stateOf(directories, settingsContext) {
    try {
        return tokenizerStateFor(directories, settingsContext) ?? null;
    } catch (error) {
        console.warn('No connection to count with:', error?.message ?? error);
        return null;
    }
}

/**
 * @param {TokenizerState | null} state
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @returns {Promise<Counting | null>}
 */
async function openCounting(state, directories, settingsContext) {
    if (!state) return null;
    const recoveries = recoveriesOf(state.url);
    const opened = await openTokenizer(state, directories, { settingsContext });
    const key = await countingKey(state, opened);
    return countingWith(await opened.storedCounter(), state.api, recoveries === 0 ? key : `${key}\n${recoveries}`, opened.writeTokenCounts);
}

/**
 * @typedef {object} CountJob
 * @property {import('./user-stores.js').UserStore} store
 * @property {Counting} counting
 * @property {{ node_id: string, text: string, hash: number }[]} items
 * @property {number} next
 * @property {number} left
 * @property {PushedCount[]} counted
 * @property {ReturnType<typeof setTimeout> | null} timer
 */

/** @type {CountJob[]} */
const jobs = [];
let running = 0;
/** @type {Map<string, Promise<number | null>>} */
const inFlight = new Map();

/**
 * @param {Counting} counting
 * @param {string} text
 */
function countOnce(counting, text) {
    const key = `${counting.key}\n${text}`;
    let counted = inFlight.get(key);
    if (!counted) {
        counted = counting.count(text).finally(() => inFlight.delete(key));
        inFlight.set(key, counted);
    }
    return counted;
}

/**
 * @param {CountJob} job
 */
function pushCounts(job) {
    if (job.timer) clearTimeout(job.timer);
    job.timer = null;
    if (!job.counted.length) return;
    job.store.events.emit(MESSAGE_COUNTS_EVENT, job.counted.splice(0));
}

/**
 * @param {CountJob} job
 * @param {{ node_id: string, text: string, hash: number }} item
 */
async function countItem(job, item) {
    try {
        const count = await countOnce(job.counting, item.text);
        if (typeof count === 'number') {
            job.counted.push({ node_id: item.node_id, hash: item.hash, key: job.counting.key, count });
            job.timer ??= setTimeout(() => pushCounts(job), PUSH_EVERY_MS);
        }
    } catch (error) {
        console.warn('Could not count a message:', error);
    } finally {
        job.left--;
        if (job.left === 0) {
            pushCounts(job);
            jobs.splice(jobs.indexOf(job), 1);
            job.counting.write().catch(error => console.error('Failed to store token counts:', error));
        }
    }
}

function countNext() {
    while (running < COUNTING_AT_ONCE) {
        const job = jobs.findLast(j => j.next < j.items.length);
        if (!job) return;
        const item = job.items[job.next++];
        running++;
        void countItem(job, item).finally(() => {
            running--;
            countNext();
        });
    }
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {Counting} counting
 * @param {{ node_id: string, text: string, hash: number }[]} items
 */
function countLater(store, counting, items) {
    jobs.push({ store, counting, items, next: 0, left: items.length, counted: [], timer: null });
    countNext();
}

/**
 * The cached counts of `texts`. The others are null and counted in the background: `MESSAGE_COUNTS_EVENT` tells each.
 * @param {import('./user-stores.js').UserStore} store
 * @param {Counting} counting
 * @param {{ node_id: string, text: string }[]} texts the newest message last
 * @returns {Promise<(number | null)[]>}
 */
export async function countsOf(store, counting, texts) {
    const counts = await Promise.all(texts.map(({ text }) => counting.known(text).catch(() => null)));
    const missing = texts.filter((_, i) => counts[i] === null).reverse();
    if (missing.length) countLater(store, counting, missing.map(({ node_id, text }) => ({ node_id, text, hash: getStringHash(text) })));
    return counts;
}

/**
 * How the tab the chat is shown in counts; null without a tokenizer. The model's server may be asked first, which can
 * take as long as it likes to answer.
 * @param {import('./chat-request.js').ChatContext} chat
 * @returns {Promise<Counting | null>}
 */
export async function countingOf(chat) {
    const settingsContext = await chatSettings(chat);
    return openCounting(stateOf(chat.directories, settingsContext), chat.directories, settingsContext);
}

/** @type {WeakMap<object, Map<string, { counting: Counting | null, isOpening: boolean }>>} by store and connection */
const lastCountings = new WeakMap();

/**
 * `countingOf` as it last was, without waiting for the model's server; null before it answered. It is asked again each
 * time, and `MESSAGE_COUNTS_EVENT` tells when what it says makes a difference.
 * @param {import('./chat-request.js').ChatContext} chat
 * @returns {Promise<Counting | null>}
 */
export async function lastCountingOf(chat) {
    const { directories, store } = chat;
    const settingsContext = await chatSettings(chat);
    const state = stateOf(directories, settingsContext);
    if (!state) return null;
    const known = lastCountings.get(store.lib.store) ?? new Map();
    lastCountings.set(store.lib.store, known);
    const key = JSON.stringify(state);
    const last = known.get(key) ?? { counting: null, isOpening: false };
    known.set(key, last);
    const { counting } = last;
    if (!last.isOpening) {
        last.isOpening = true;
        outsideReadings(() => openCounting(state, directories, settingsContext)).then(opened => {
            last.counting = opened;
            if (opened?.key !== counting?.key) store.events.emit(MESSAGE_COUNTS_EVENT, []);
        }).catch(error => console.warn('Could not open the tokenizer to count with:', error)).finally(() => { last.isOpening = false; });
    }
    return counting;
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {Counting} counting
 * @param {import('./message-counts.js').CountSources} sources
 * @param {{ pushStored?: boolean }} [options] `pushStored`: also push cached counts, for a response already sent
 * @returns {Promise<Record<string, CountRecord>>}
 */
export async function countForPage(store, counting, sources, { pushStored = false } = {}) {
    const targets = targetsOf(sources);
    const found = await Promise.all(targets.map(target => counting.known(target.text).catch(() => null)));
    /** @type {Record<string, CountRecord>} */
    const records = {};
    const misses = [];
    /** @type {PushedCount[]} */
    const hits = [];
    targets.forEach((target, i) => {
        const hash = getStringHash(target.text);
        const extra = { ...extraOf(target.holder.extra) };
        delete extra.token_count;
        delete extra.token_count_hash;
        delete extra.token_count_key;
        delete extra.token_count_waiting;
        const count = found[i];
        if (typeof count === 'number') {
            Object.assign(extra, { token_count: count, token_count_hash: hash, token_count_key: counting.key });
            if (target.key !== null) {
                records[target.key] = { count, hash, key: counting.key };
                hits.push({ node_id: target.key, hash, key: counting.key, count });
            }
        } else {
            extra.token_count_waiting = counting.key;
            if (target.key !== null) {
                records[target.key] = { waiting: counting.key };
                misses.push({ node_id: target.key, text: target.text, hash });
            }
        }
        target.holder.extra = extra;
    });
    if (pushStored && hits.length) store.events.emit(MESSAGE_COUNTS_EVENT, hits);
    if (misses.length) countLater(store, counting, misses);
    else counting.write().catch(error => console.error('Failed to store token counts:', error));
    return records;
}

/**
 * Gives each message its cached count (`Counting.known`) or `token_count_waiting`, without waiting: the count is pushed
 * once computed.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {import('./message-counts.js').CountSources} sources `extra` of each is replaced in place
 * @param {{ pushStored?: boolean }} [options]
 * @returns {Promise<Record<string, CountRecord>>}
 */
export async function countInChat(chat, sources, options) {
    const counting = await countingOf(chat);
    return counting ? countForPage(chat.store, counting, sources, options) : {};
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown[]} nodeIds
 */
export async function storedMessages(chat, nodeIds) {
    const ids = [...new Set(nodeIds.filter(id => typeof id === 'string' && id !== ''))].map(String);
    const chatMessages = await Promise.all(ids.map(id => chat.store.chats.displayedMessage(chat.tree, id)));
    return chatMessages.flatMap((message, i) => (message ? [{ ...message, node_id: ids[i] }] : []));
}

/**
 * @param {import('express').Request} request
 * @param {unknown} history
 * @param {unknown[]} nodeIds
 */
export async function pushStoredCounts(request, history, nodeIds) {
    const chat = await chatContext(request, history);
    if (!chat) return;
    const messages = await storedMessages(chat, nodeIds);
    if (messages.length) await countInChat(chat, { messages }, { pushStored: true });
}
