import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import { textEdit } from './text-edit.js';
import { baseOf, draftAfterSend, mergeDraft } from './draft-merge.js';
import { META, TOP, decodeMessage, encodeMessage, messageRecords, speakerIdOf } from './chat-codec.js';
import { avatarRefString, RESOLVED_AVATAR, RESOLVED_AVATAR_STILL, resolveAvatars, withoutResolvedAvatar } from './avatar-refs.js';
import { CHAT_BUNDLE, CHAT_SETTING, CHAT_STATEMENTS, STATEMENT_PREFIX, TYPE, chatStatementsAt } from './library-codes.js';
import { ITEMIZED_PROMPT_FLAG } from './prompt-itemization.js';
import { jsonHash } from '../public/scripts/hash-utils.js';
import { bookKey } from './world-info-keys.js';
import { searchClauses } from './search-clauses.js';
import { SPACE, actorIds, idOf } from './actor-ids.js';
import { humanizedDateTime, humanizedTail } from '../public/scripts/humanized-date.js';
import { hashGreetingText } from './greeting-ops.js';
import { bookmarkNameStyleDeletes } from './bookmark-name-styles.js';
import { authoredContent } from './message-authorship.js';
import { countCommits } from './store-revision.js';
import { changing } from '../engine/changes.js';
import { fromUpstreamMetadata } from './upstream-chat-metadata.js';
import { wellFormed } from './well-formed.js';
import { DAMAGED_MESSAGE, DamagedRefusal, damagedId, idOfDamaged } from './damaged.js';

export { SPACE };


const zstdCompress = promisify(zlib.zstdCompress);
const zstdDecompress = promisify(zlib.zstdDecompress);

export const SESSION_NAMESPACE = 'b3c3d5a0-6b5e-4f61-9d2e-5a0c1f7e9e21';

export const MODE = Object.freeze({ following: 1, pinned: 2 });

const DECIMAL = /^(0|[1-9][0-9]*)$/;

/**
 * Index of the sibling on `side`. 'before' wraps from the first to the last (like the left arrow); 'after' doesn't wrap.
 * @param {{ index: number, count: number }} place
 * @param {'before' | 'after'} side
 * @returns {number | null} null when there is none
 */
function besideIndex({ index, count }, side) {
    const beside = side === 'after' ? (index + 1 < count ? index + 1 : null) : index === 0 ? count - 1 : index - 1;
    return beside === index ? null : beside;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param {string} uuid
 * @returns {number | null}
 */
export function sessionTime(uuid) {
    if (!UUID.test(uuid) || uuid[14] !== '7') return null;
    return Number.parseInt(uuid.slice(0, 8) + uuid.slice(9, 13), 16);
}

/**
 * @param {string} name
 * @param {(name: string) => Promise<boolean>} taken
 * @returns {Promise<string>}
 */
export async function freeName(name, taken) {
    if (!await taken(name)) return name;
    const tail = humanizedTail(name);
    for (let i = 1; ; i++) {
        const next = tail === null ? `${name} (${i + 1})` : `${tail.head}${humanizedDateTime(tail.time + i)}`;
        if (!await taken(next)) return next;
    }
}

/**
 * The first free name of the form "<word> N", counting from 1.
 * @param {string} word
 * @param {(name: string) => Promise<boolean>} taken
 * @returns {Promise<string>}
 */
export async function numberedName(word, taken) {
    for (let i = 1; ; i++) {
        const name = `${word} ${i}`;
        if (!await taken(name)) return name;
    }
}

/**
 * @param {{ group: boolean, name: string }} owner
 * @param {number} time
 */
export function chatNameAt(owner, time) {
    return owner.group ? humanizedDateTime(time) : `${owner.name} - ${humanizedDateTime(time)}`;
}

export const AUTHOR = Object.freeze({ user: 0, script: 1, model: 2, rule: 3, migration: 4 });
const PRODUCED = 16;

const DERIVED_METADATA = new Set(['integrity', 'main_chat', 'fork_point', '_tree_stored']);

const WORLD_INFO = 'world_info';
const LINK = '\u0001';

export function newSessionKey() {
    const b = crypto.randomBytes(16);
    const ms = BigInt(Date.now());
    for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * @param {string} namespace
 * @param {string} name
 */
export function uuidV5(namespace, name) {
    const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
    const hash = crypto.createHash('sha1').update(ns).update(name, 'utf8').digest();
    hash[6] = (hash[6] & 0x0f) | 0x50;
    hash[8] = (hash[8] & 0x3f) | 0x80;
    const h = hash.subarray(0, 16).toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * @param {string} handle
 * @param {bigint} tree
 */
export function defaultSessionKey(handle, tree) {
    return uuidV5(SESSION_NAMESPACE, `${handle}\0${tree}`);
}

/**
 * @typedef {{ key: string, value?: unknown }} StateOp
 * @typedef {{ key: string, json: string | null }} ProducedChange
 */

/**
 * @param {StateOp[] | null | undefined} ops
 * @param {Map<string, string>} state
 * @returns {ProducedChange[]}
 */
function producedChanges(ops, state) {
    /** @type {ProducedChange[]} */
    const out = [];
    for (const op of Array.isArray(ops) ? ops : []) {
        if (typeof op?.key !== 'string' || DERIVED_METADATA.has(op.key)) continue;
        const json = op.value === undefined ? undefined : JSON.stringify(op.value);
        if (state.get(op.key) === json) continue;
        if (json === undefined) state.delete(op.key);
        else state.set(op.key, json);
        out.push({ key: op.key, json: json ?? null });
    }
    return out;
}

/**
 * @param {ProducedChange[]} changes
 * @param {(json: string, records: object[]) => Promise<string>} link (`withWorldLinks`)
 * @param {object[]} records receives records for books the links create
 * @returns {Promise<ProducedChange[]>} stored form: each world_info value replaced by a link to its book
 */
async function linkedChanges(changes, link, records) {
    const out = [];
    for (const c of changes) out.push(c.key === WORLD_INFO && c.json !== null ? { key: c.key, json: await link(c.json, records) } : c);
    return out;
}

/**
 * @param {Record<string, any>} now
 * @param {{ content?: unknown, patch?: unknown, unset?: unknown }} edit
 * @returns {Record<string, any> | null}
 */
function patchedContent(now, edit) {
    if (edit.content && typeof edit.content === 'object') return JSON.parse(JSON.stringify(edit.content));
    const patch = edit.patch && typeof edit.patch === 'object' && !Array.isArray(edit.patch) ? edit.patch : null;
    const unset = Array.isArray(edit.unset) ? edit.unset.filter(k => typeof k === 'string') : [];
    if (patch === null && unset.length === 0) return null;
    const inExtra = (/** @type {string} */ k) => k.startsWith('extra.') && k.length > 6;
    const next = { ...now };
    for (const [k, v] of Object.entries(patch ?? {})) if (!inExtra(k)) next[k] = v;
    for (const k of unset) if (!inExtra(k)) delete next[k];
    const extraKeys = [...Object.keys(patch ?? {}), ...unset].filter(inExtra);
    if (extraKeys.length) {
        const extra = next.extra && typeof next.extra === 'object' && !Array.isArray(next.extra) ? { ...next.extra } : {};
        for (const [k, v] of Object.entries(patch ?? {})) if (inExtra(k)) extra[k.slice(6)] = v;
        for (const k of unset) if (inExtra(k)) delete extra[k.slice(6)];
        next.extra = extra;
    }
    return storedForm(next);
}

/**
 * Identity input for the store (`identity::Probe` in engine/src/store/identity.rs): written `content`, `speaker`, and
 * the `produced` changes (world_info values linked) applied after those of stored message `changesOf`, if given.
 * Messages with equal identity are the same message.
 * @param {Record<string, any>} content
 * @param {bigint | null} speaker stored (`speakerIdOf`) or to-be-stored (`speakerFor`) speaker id
 * @param {{ key: string, json: string | null }[]} produced
 * @param {bigint} [changesOf]
 */
function contentProbe(content, speaker, produced, changesOf) {
    const enc = encodeMessage(withoutResolvedAvatar(content), 0, null);
    return {
        flags: enc.flags,
        text: enc.text,
        speaker,
        values: [...enc.values].map(([field, json]) => ({ field, json })),
        produced: produced.map(c => ({ key: c.key, value: c.json })),
        ...(changesOf === undefined ? {} : { changesOf }),
    };
}

/**
 * @param {Record<string, any>} msg
 * @returns {Record<string, any>}
 */
export function storedForm(msg) {
    const clone = { ...msg };
    delete clone.node_id;
    if (clone.extra && typeof clone.extra === 'object') {
        clone.extra = { ...clone.extra };
        for (const k of ['branches', 'bookmark_link', ITEMIZED_PROMPT_FLAG, 'token_count', 'token_count_hash', 'token_count_key', 'token_count_waiting', 'text_token_count', 'macro_values']) delete clone.extra[k];
    }
    return JSON.parse(JSON.stringify(clone));
}

/**
 * A card greeting offered as a tree's first message. `card` is the tree's own character or a group member.
 * @typedef {{ card: bigint, id: number, text: string }} TreeGreeting
 */

/**
 * The character whose greetings an opening can match: its speaker, else the tree's character (a user opening in a
 * character tree). A group tree isn't a character, so a user opening there matches no greeting.
 * @param {bigint} tree
 * @param {bigint | null} speaker stored speaker id
 * @returns {bigint}
 */
function firstMessageCard(tree, speaker) {
    return speaker ?? tree;
}

const GROUP_SPAN = 2n ** 32n;

/**
 * Opening group for a card greeting: `id + 1` for the tree's own character, `card * 2^32 + id + 1` for another
 * character (a group member). Group 0 holds openings from no greeting. Both ids must be below 2^32.
 * @param {bigint} tree
 * @param {bigint} card
 * @param {number} id
 * @returns {bigint}
 */
export function greetingGroup(tree, card, id) {
    if (!Number.isInteger(id) || id < 0 || BigInt(id) + 1n >= GROUP_SPAN || card < 0n || card >= GROUP_SPAN) {
        throw new RangeError(`greeting ${id} of character ${card} has no opening group`);
    }
    return (card === tree ? 0n : card * GROUP_SPAN) + BigInt(id) + 1n;
}

/**
 * A first message whose text equals a greeting of `card` is linked to it (greeting id + text hash); any other keeps
 * its origin greeting, unlinked.
 * @param {Record<string, any>} content
 * @param {TreeGreeting[]} greetings
 * @param {bigint} card from `firstMessageCard`
 * @returns {Record<string, any>}
 */
export function linkedToCard(content, greetings, card) {
    const same = typeof content?.mes === 'string' ? greetings.find(g => g.card === card && g.text === content.mes) : undefined;
    const extra = { ...(content?.extra && typeof content.extra === 'object' ? content.extra : {}) };
    if (same) {
        extra.greeting_id = same.id;
        extra.greeting_hash = hashGreetingText(same.text);
    } else {
        delete extra.greeting_hash;
        if (!Number.isInteger(extra.greeting_id)) delete extra.greeting_id;
    }
    return { ...content, extra };
}

/**
 * @param {Record<string, any>} msg imported message
 * @returns {Record<string, any>} `msg` without upstream's swipe fields (`swipesOf` turns those into alternatives)
 */
function withoutSwipes(msg) {
    const clone = { ...msg };
    for (const k of ['swipes', 'swipe_id', 'swipe_info', 'swipe_speaker_default']) delete clone[k];
    return clone;
}

/**
 * @param {Record<string, any>} msg
 * @returns {{ contents: Record<string, any>[], selected: number, nodeIds: (string | null)[] }}
 */
function swipesOf(msg) {
    const rawSwipes = Array.isArray(msg.swipes) ? msg.swipes : null;
    const single = { contents: [storedForm(withoutSwipes(msg))], selected: 0, nodeIds: [msg.node_id ?? null] };
    if (rawSwipes === null || rawSwipes.length === 0) return single;
    const rawSel = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    const rawInfo = Array.isArray(msg.swipe_info) ? msg.swipe_info : [];
    const kept = [];
    const slotId = (/** @type {any} */ info) => (info && typeof info === 'object' && info.node_id != null ? info.node_id : null);
    const claimedElsewhere = msg.node_id != null && rawInfo.some((info, i) => i !== rawSel && slotId(info) === msg.node_id);
    for (let i = 0; i < rawSwipes.length; i++) {
        if (typeof rawSwipes[i] !== 'string') continue;
        const info = rawInfo[i];
        kept.push({
            text: i === rawSel && typeof msg.mes === 'string' ? msg.mes : rawSwipes[i],
            info,
            wasSelected: i === rawSel,
            nodeId: slotId(info) ?? (i === rawSel && !claimedElsewhere ? msg.node_id ?? null : null),
        });
    }
    if (kept.length === 0) return single;
    const def = msg.swipe_speaker_default;
    const defName = def && def.name !== undefined ? def.name : msg.name;
    const defIsUser = def ? (def.is_user ?? false) : (msg.is_user ?? false);
    const contents = kept.map(({ text, info }) => {
        const alt = { ...msg, mes: text, name: defName, is_user: defIsUser };
        if (info && typeof info === 'object') {
            if (info.send_date !== undefined) alt.send_date = info.send_date;
            if (info.extra && typeof info.extra === 'object') alt.extra = { ...(msg.extra || {}), ...info.extra };
            if (info.gen_started !== undefined) alt.gen_started = info.gen_started;
            if (info.gen_finished !== undefined) alt.gen_finished = info.gen_finished;
            if (info.name !== undefined) alt.name = info.name;
            if (info.is_user !== undefined) alt.is_user = !!info.is_user;
        }
        return storedForm(withoutSwipes(alt));
    });
    const selected = Math.max(0, kept.findIndex(k => k.wasSelected));
    return { contents, selected, nodeIds: kept.map(k => k.nodeId) };
}

/**
 * @param {Record<string, any> | null | undefined} o message
 * @returns {{ original_avatar?: string, force_avatar?: string, force_avatar_url?: string, force_avatar_url_still?: string }}
 *   avatar fields and `resolveAvatars` thumbnails; needed when swiping to an alternative by another speaker
 */
function avatarOf(o) {
    /** @type {Record<string, string>} */
    const avatar = {};
    for (const field of ['original_avatar', 'force_avatar', RESOLVED_AVATAR, RESOLVED_AVATAR_STILL]) {
        if (typeof o?.[field] === 'string') avatar[field] = o[field];
    }
    return avatar;
}

/** Page form of a message that can't be read. */
const damagedMessage = () => ({ damaged: true, name: '', is_user: false, is_system: false, mes: '', extra: {} });

/** @param {any} stored */
const isItemized = stored => !stored.damaged && !!stored.itemized;

/** @param {Record<string, any> | undefined} o */
const textInList = o => (o?.damaged ? DAMAGED_MESSAGE : o?.mes || null);

/**
 * @param {string|null} nodeId
 * @param {Record<string, any>} o
 * @param {boolean} itemized
 */
function swipeEntry(nodeId, o, itemized) {
    /** @type {Record<string, any> & { node_id: string|null, mes: string, extra: Record<string, any> }} */
    const entry = { ...(o?.damaged ? { damaged: true } : {}), node_id: nodeId, mes: o?.mes ?? '', send_date: o?.send_date, extra: o?.extra ?? {}, name: o?.name, is_user: !!o?.is_user, ...avatarOf(o), ...(typeof o?.persona === 'string' ? { persona: o.persona } : {}) };
    if (itemized) entry.extra = { ...(entry.extra && typeof entry.extra === 'object' ? entry.extra : {}), [ITEMIZED_PROMPT_FLAG]: true };
    return entry;
}

/**
 * @typedef {import('./chat-codec.js').Speaker} Speaker
 * @typedef {object} People
 * @property {(ids: bigint[], o?: { shown?: boolean }) => Promise<Map<bigint, Speaker>>} speakers a damaged one throws, or is
 *   left out with `shown`
 * @property {(avatars: string[]) => Promise<Map<string, Speaker>>} byAvatar
 * @property {(ids: bigint[]) => Promise<Map<bigint, { group: boolean, name: string, created: number }>>} owners
 * @property {(card: bigint) => Promise<{ greetings: { id: number, text: string }[], defaultId: number | null, defaultEpoch: number } | null>} [greetingModel]
 * @property {(cards: bigint[]) => Promise<Map<bigint, Map<number, number>>>} [greetingTimes] card -> greeting id ->
 *   text write time (ms), where known; doesn't read whole cards
 * @property {(tree: bigint) => Promise<{ id: bigint, avatar: string }[]>} [members] group member cards, in order
 * @property {Books} [books]
 */

/**
 * @typedef {object} Books
 * @property {<T>(keys: string[], fn: () => Promise<T>) => Promise<T>} lane
 * @property {(key: string) => Promise<bigint | null>} find
 * @property {() => bigint} newId
 * @property {(ids: bigint[]) => Promise<({ key: string | null } | null)[]>} resolved
 */

/**
 * @typedef {object} Actor
 * @property {string} user
 * @property {string | null} [session]
 */

/**
 * @typedef {{ node_id: string, mes: string, name: string, is_user: boolean, is_system: boolean, send_date: unknown }} HistoryMessage
 */

/**
 * @typedef {object} ListRow
 * @property {'at' | 'group' | 'bookmark'} kind 'at': a message tabs are at; 'group': leaves shown as the latest;
 *   'bookmark': a bookmark at a message no tip shows
 * @property {bigint} tree
 * @property {string | null} at null for a bookmark at the tree's root
 * @property {string | null} bookmark
 * @property {string | null} name
 * @property {{ node_id: string | null, number: number | null } | null} split for 'group': where the leaves split off
 *   (message number from 0); both null at the root
 * @property {number} others for 'group': number of other leaves
 * @property {string | null} group for 'group': id for `historyLeaves`
 * @property {string} position cursor for the rows after this one
 * @property {number} message_count
 * @property {boolean} count_estimate
 * @property {string | null} last_mes
 * @property {number | null} last_activity
 * @property {Record<string, unknown>} [chat_metadata]
 */

/**
 * @typedef {object} HistoryEntry
 * @property {'at' | 'group'} kind
 * @property {bigint} tree
 * @property {HistoryMessage} message where tabs are, or the group's latest leaf
 * @property {{ node_id: string | null, number: number | null } | null} split for 'group': where the leaves split off
 *   (message number from 0); both null at the root
 * @property {number} leaves for 'group': leaf count
 * @property {string | null} group for 'group': id for `historyLeaves`
 */

/**
 * @typedef {object} EditRequest
 * @property {bigint} tree
 * @property {Actor} actor
 * @property {boolean} [preview]
 * @property {{ bookmarks?: string[], changes?: string[] } | 'any'} [confirm]
 */

/**
 * @typedef {{ bookmarks: { id: string, name: string | null, node_id: string }[], changes: { id: string, key: string | number, node_id: string | null }[] }} Drops
 * @typedef {{ ok: true, preview?: true, drops?: Drops, copied?: Record<string, string> } | { ok: false, reason: string, drops?: Drops }} EditOutcome
 */

/**
 * Greetings offered as a tree's first message (`cardGreetings`): the character's, or every member's in member order.
 * Parallel arrays: greeting k is `greetings[k]` (page form) of `cards[k]`/`avatars[k]`, id `ids[k]`, default epoch
 * `epochs[k]`. `defaultAt` is the index of the first card-with-greetings' default; null if it has none.
 * @typedef {{ greetings: Record<string, any>[], ids: number[], cards: bigint[], avatars: string[], epochs: number[], defaultAt: number | null }} CardGreetings
 */

/** @type {CardGreetings} */
const NO_GREETINGS = Object.freeze({ greetings: [], ids: [], cards: [], avatars: [], epochs: [], defaultAt: null });

/**
 * @typedef {{ card: bigint, id: number }} GreetingRef
 */

/** @typedef {{ node: bigint } | { greeting: GreetingRef, epoch: number }} SameSwipe */

/**
 * @typedef {{ card: bigint, id: number, text: string }} OpeningGreeting
 */

/**
 * An opening at `index`: an unstored card greeting, or a stored opening with the greeting it holds (if any).
 * @typedef {{ index: number, greeting: OpeningGreeting } | { index: number, node: bigint, holds: OpeningGreeting | null }} OpeningEntry
 */

/**
 * Result of the store's `openings` query. `places` is null for ids not in the tree; `greeting` is the requested
 * greeting's index and the stored opening standing in for it.
 * @typedef {object} Openings
 * @property {number} total
 * @property {number} stored
 * @property {{ card: bigint, greetings: number, default: number | null, epoch: number }[]} cards
 * @property {(number | null)[]} places
 * @property {{ index: number, standin: bigint | null } | null} greeting
 * @property {OpeningEntry[]} entries
 */

/**
 * Position among alternatives: last, first, right after sibling `after`, or as a
 * version of sibling `from` (after it and its earlier versions).
 * @typedef {{ last: true } | { first: true } | { after: string } | { from: string }} InsertPosition
 */
/** @type {InsertPosition} */
export const LAST = Object.freeze({ last: true });

/**
 * What a draft follows: a stored message, a tree root, or a card entity + greeting id.
 * @typedef {{ message: bigint } | { tree: bigint, greeting?: number }} DraftOwner
 */

/**
 * A draft save: `text` plus `changes` from its base (undoing them yields the base, `baseOf`). `tab` and `change`
 * identify the source tab and its latest edit included, echoed with the resulting draft.
 * @typedef {{ text: string, changes: import('./draft-merge.js').DraftChange[], tab?: string, change?: string }} DraftSave
 */

/**
 * Committed draft record -> resulting text and source save.
 * @type {WeakMap<object, { text: string, tab?: string, change?: string }>}
 */
const draftWrites = new WeakMap();

/**
 * @param {object} record committed draft record
 * @returns {{ text: string, tab?: string, change?: string } | undefined}
 */
export function draftWriteOf(record) {
    return draftWrites.get(record);
}

/**
 * Record turning draft `now` into `next`: an edit of the stored text, the whole text if none is stored, an empty value
 * to clear; null if unchanged. Based on `now` as read by `ChatEngine.draftAt`.
 * @param {DraftOwner} owner
 * @param {{ text: string, version: bigint | null }} now
 * @param {string} next
 * @param {{ user: bigint, session?: bigint }} who
 * @param {{ tab?: string, change?: string }} from source save
 * @returns {object | null}
 */
function draftRecord(owner, now, next, who, { tab, change }) {
    if (next === now.text) return null;
    const record = now.text === '' || next === ''
        ? { kind: 'draftValue', ...owner, text: next, ...who, basis: now.version }
        : { kind: 'draftEdit', ...owner, ...textEdit(now.text, next), ...who, basis: now.version };
    draftWrites.set(record, { text: next, ...(typeof tab === 'string' ? { tab } : {}), ...(typeof change === 'string' ? { change } : {}) });
    return record;
}

export class PlaceError extends Error {}

/**
 * @param {unknown} given request `insertAt`
 * @returns {InsertPosition | null} null if invalid
 */
export function insertPositionOf(given) {
    if (given === undefined || given === null) return LAST;
    if (typeof given !== 'object') return null;
    const g = /** @type {Record<string, unknown>} */ (given);
    if (g.first === true) return { first: true };
    if (typeof g.after === 'string' && g.after !== '') return { after: g.after };
    if (typeof g.from === 'string' && g.from !== '') return { from: g.from };
    if (g.last === true) return LAST;
    return null;
}

const EPOCH = 2 ** 32;

/**
 * @param {number | null} greetingId
 * @param {number} epoch
 * @returns {number} stored form of the choice
 */
export function greetingChoice(greetingId, epoch) {
    return greetingId === null ? 0 : epoch * EPOCH + greetingId + 1;
}

/**
 * All placements of messages under a parent within one commit go through here.
 * Invariant: no two children of a parent share an identity (`contentProbe`). Placing a message where a same-identity
 * sibling exists merges it into that sibling: its children are placed under the sibling (recursively), its bookmarks
 * move to it, and it is deleted with its own state changes.
 * Lookups see the tree as the commit leaves it so far: stored messages come from the store's identity index, and
 * this commit's writes, moves and edits are tracked here. `finish` retargets the commit's session records to the
 * surviving messages and deletes the merged ones.
 */
class Placement {
    /**
     * @param {ChatEngine} engine
     * @param {bigint} tree
     * @param {{ user: bigint, session: bigint | null }} who
     * @param {object[]} records the commit's records, where the placement's go
     */
    constructor(engine, tree, who, records) {
        this.engine = engine;
        this.tree = tree;
        this.records = records;
        this.actorPart = { user: who.user, ...(who.session === null ? {} : { session: who.session }) };
        /** @type {Map<bigint, { parent: bigint | null, key: string }>} parent and identity of each message this commit writes, moves or edits */
        this.placed = new Map();
        /** @type {Map<bigint, bigint | null>} new parent of each moved message */
        this.parents = new Map();
        /** @type {Set<bigint>} messages leaving their parent in this commit, not yet moved */
        this.away = new Set();
        /** @type {Set<bigint>} */
        this.written = new Set();
        /** @type {Map<bigint, bigint>} merged message -> merge target */
        this.into = new Map();
        /** @type {Set<bigint>} messages deleted without a merge target */
        this.removed = new Set();
        /** @type {Set<bigint>} roots of subtrees this commit also deletes */
        this.deleted = new Set();
    }

    /**
     * Registers subtrees this commit also deletes, so nothing is placed into them.
     * @param {bigint[]} roots
     */
    deleting(roots) {
        for (const r of roots) this.deleted.add(r);
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<string[]>} identities as of this point in the commit
     */
    async storedKeys(ids) {
        const stored = ids.filter(id => !this.placed.has(id));
        const found = new Map((await this.engine.identities(stored)).map((key, i) => [stored[i], key]));
        return ids.map(id => /** @type {string} */ (this.placed.get(id)?.key ?? found.get(id)));
    }

    /**
     * @param {bigint} id
     * @returns {Promise<bigint | null>}
     */
    async parentOf(id) {
        const placed = this.placed.get(id);
        if (placed) return placed.parent;
        return (await this.engine.stored([id])).get(id)?.parent ?? null;
    }

    /**
     * @param {bigint} id
     * @returns {boolean} whether `id` is still in a list at this point in the commit (at its stored place unless placed)
     */
    stays(id) {
        return !this.into.has(id) && !this.removed.has(id) && !this.deleted.has(id) && !this.away.has(id);
    }

    /**
     * @param {bigint | null} parent
     * @returns {Promise<Set<bigint>>} children of `parent` at this point in the commit
     */
    async kids(parent) {
        const stored = parent !== null && this.written.has(parent) ? [] : await this.engine.children(this.tree, parent);
        const kids = new Set(stored.filter(id => this.stays(id) && (!this.placed.has(id) || this.placed.get(id)?.parent === parent)));
        for (const [id, at] of this.placed) if (at.parent === parent && this.stays(id)) kids.add(id);
        return kids;
    }

    /**
     * @param {bigint | null} parent
     * @param {string} key
     * @param {bigint | null} [except]
     * @returns {Promise<bigint | null>} child of `parent` with identity `key`, excluding `except`
     */
    async match(parent, key, except = null) {
        for (const [id, at] of this.placed) if (at.parent === parent && at.key === key && id !== except && this.stays(id)) return id;
        if (parent !== null && this.written.has(parent)) return null;
        for (const id of await this.engine.sameMessages(this.tree, parent, key)) {
            if (id !== except && this.stays(id) && !this.placed.has(id)) return id;
        }
        return null;
    }

    /**
     * Adds a message under `parent`; `write` runs only if no child has identity `key`.
     * @param {bigint | null} parent
     * @param {string} key
     * @param {() => bigint | Promise<bigint>} write writes the message's records, except its list place
     * @returns {Promise<{ id: bigint, made: boolean }>}
     */
    async add(parent, key, write) {
        const same = await this.match(parent, key);
        if (same !== null) return { id: same, made: false };
        const id = await write();
        this.written.add(id);
        this.placed.set(id, { parent, key });
        return { id, made: true };
    }

    /**
     * @param {bigint} id
     * @param {bigint | null} parent
     * @returns {Promise<bigint>} `id`, or the message it merged into
     */
    async move(id, parent) {
        const [key] = await this.storedKeys([id]);
        this.away.delete(id);
        const same = await this.match(parent, key, id);
        if (same !== null) {
            await this.merge(id, same);
            return same;
        }
        this.records.push({ kind: 'messageParent', message: id, ...(parent === null ? {} : { parent }), ...this.actorPart });
        this.parents.set(id, parent);
        this.placed.set(id, { parent, key });
        return id;
    }

    /**
     * Merges `from` into `to`: same identity, same parent.
     * @param {bigint} from
     * @param {bigint} to
     */
    async merge(from, to) {
        const under = [...await this.kids(from)];
        this.into.set(from, to);
        for (const c of under) await this.move(c, to);
        const time = this.engine.now();
        for (const b of /** @type {bigint[]} */ (await this.engine.store.chatQuery('bookmarksAt', { message: from }))) {
            this.records.push({ kind: 'positionMove', id: b, time, at: to });
        }
    }

    /**
     * Marks `id` as leaving its parent; call before `move`.
     * @param {bigint} id
     */
    leaving(id) {
        this.away.add(id);
    }

    /**
     * Deletes a childless message that has no merge target.
     * @param {bigint} id
     */
    remove(id) {
        this.removed.add(id);
    }

    /**
     * Records an in-place edit of `id` to identity `key`.
     * @param {bigint} id
     * @param {string} key
     */
    async edited(id, key) {
        this.placed.set(id, { parent: await this.parentOf(id), key });
    }

    /**
     * @param {bigint} id
     * @returns {bigint} `id`, or its merge target
     */
    survivor(id) {
        let at = id;
        while (this.into.has(at)) at = /** @type {bigint} */ (this.into.get(at));
        return at;
    }

    /**
     * @param {bigint} id
     * @returns {boolean} whether this commit merges or removes `id`
     */
    gone(id) {
        return this.into.has(id) || this.removed.has(id);
    }

    /** @returns {bigint[]} */
    merged() {
        return [...this.into.keys()];
    }

    /**
     * Retargets the commit's session records and moved bookmarks to surviving messages, and deletes merged and removed
     * messages not already inside a deleted subtree.
     */
    async finish() {
        const session = this.actorPart.session;
        if (session !== undefined && !this.records.some(r => /** @type {any} */ (r).session === session && ['pointerMove', 'pointerRoot'].includes(/** @type {any} */ (r).kind))) {
            const [now] = await this.engine.store.chatQuery('sessions', { ids: [session] });
            if (now?.tree === this.tree && now.at !== null && this.into.has(now.at)) this.records.push({ kind: 'pointerMove', session, user: this.actorPart.user, target: now.at });
        }
        for (const r of /** @type {Record<string, any>[]} */ (this.records)) {
            if (r.kind === 'forkSelection') {
                r.reply = this.survivor(r.reply);
                if (r.message !== undefined) r.message = this.survivor(r.message);
            } else if (r.kind === 'pointerMove') r.target = this.survivor(r.target);
            else if (r.kind === 'positionMove' && r.at !== undefined) r.at = this.survivor(r.at);
        }
        const gone = [...this.into.keys(), ...this.removed];
        const time = this.engine.now();
        const deleting = new Set([...gone, ...this.deleted]);
        for (const m of gone) {
            const path = /** @type {bigint[]} */ (await this.engine.store.chatQuery('path', { tree: this.tree, at: m }));
            let held = false;
            for (let i = path.length - 2; i >= 0 && !this.parents.has(path[i + 1]); i--) {
                if (deleting.has(path[i])) held = true;
            }
            if (!held) this.records.push({ kind: 'subtreeDelete', message: m, ...this.actorPart, time });
        }
    }
}

export class ChatEngine {
    /**
     * @param {any} store
     * @param {People} people
     * @param {import('./actor-ids.js').NextIds} next
     */
    constructor(store, people, next) {
        this.store = store;
        this.people = people;
        this.next = next;
        /** @type {Map<string, Promise<unknown>>} */
        this.writing = new Map();
        this.now = () => Date.now();
    }

    /**
     * @param {any} store
     * @param {People} people
     * @param {import('./actor-ids.js').NextIds} [next]
     */
    static async open(store, people, next) {
        return new ChatEngine(countCommits(store), people, next ?? await store.chatQuery('nextIds', {}));
    }

    /**
     * @returns {import('./store-revision.js').StoreRevision} current revision; take it before a read's queries
     */
    revision() {
        return /** @type {any} */ (this.store).revision();
    }

    /**
     * Queues `write` in the tree's lane as a change (`changing`). It reads the store when its turn comes and is retried
     * on commit conflict.
     * @template T
     * @param {bigint | string} tree
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    serialized(tree, write) {
        const id = String(tree);
        const before = this.writing.get(id) ?? Promise.resolve();
        const run = before.then(() => changing(write), () => changing(write));
        const settled = run.then(() => {}, () => {});
        this.writing.set(id, settled);
        settled.then(() => {
            if (this.writing.get(id) === settled) this.writing.delete(id);
        });
        return run;
    }


    /**
     * @param {string[]} externals
     * @returns {Promise<(bigint | null)[]>}
     */
    async messageIds(externals) {
        const damaged = externals.map(idOfDamaged);
        const ids = await this.store.chatQuery('ids', { space: SPACE.message, keys: externals.filter((_, i) => damaged[i] === null) });
        let next = 0;
        return damaged.map(id => id ?? ids[next++]);
    }

    /**
     * @param {object[]} records
     * @param {bigint} id
     */
    keyNew(records, id) {
        records.push({ kind: 'keyMap', message: id, key: Buffer.from(newSessionKey(), 'utf8') });
    }

    /**
     * @param {{ id: bigint, oldKey: string | null, damaged?: object }} stored
     */
    externalId(stored) {
        if (stored.damaged) return damagedId(stored.id);
        if (typeof stored.oldKey !== 'string') throw new Error(`Message ${stored.id} has no key`);
        return stored.oldKey;
    }

    /**
     * @param {number} space
     * @param {string} key
     * @param {'position' | 'user'} counter
     * @param {object[]} records
     */
    async idOf(space, key, counter, records) {
        return idOf(this.store, this.next, space, key, counter, records);
    }

    /**
     * @param {Actor} actor
     * @param {object[]} records
     */
    async actorIds(actor, records) {
        return actorIds(this.store, this.next, actor, records);
    }


    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} p.user
     * @param {string} p.header request session header: a session id or 'none'
     * @returns {Promise<{ session: string | null, identifier: string }>}
     */
    async resolveSession({ tree, user, header }) {
        if (header === 'none') return { session: null, identifier: defaultSessionKey(user, tree) };
        const [state] = await this.store.chatQuery('keyStates', { space: SPACE.session, keys: [header] });
        if (state === 'deleted') return { session: null, identifier: defaultSessionKey(user, tree) };
        return { session: header, identifier: header };
    }

    /**
     * @param {bigint} tree
     */
    async owner(tree) {
        const owner = (await this.people.owners([tree])).get(tree);
        if (!owner) throw new Error(`tree ${tree} has no character or group owner`);
        return owner;
    }

    /**
     * @param {bigint} tree
     * @param {string} name
     * @param {bigint | null} [except]
     */
    async nameTaken(tree, name, except = null) {
        const named = await this.store.chatQuery('bookmarksNamed', { tree, name });
        return named.some((/** @type {bigint} */ b) => b !== except);
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {string} p.user
     * @returns {Promise<{ ok: true } | { ok: false, reason: 'unknown node' }>}
     */
    rememberUserPosition({ tree, at, user }) {
        return this.serialized(tree, async () => {
            /** @type {object[]} */
            const records = [];
            const uid = await this.idOf(SPACE.user, user, 'user', records);
            const m = at === null ? null : await this.messageOf(tree, at);
            if (at !== null && !m) return { ok: false, reason: 'unknown node' };
            records.push({ kind: 'userPosition', user: uid, tree, ...(m ? { at: m.id } : {}) });
            await this.store.commit(records);
            return { ok: true };
        });
    }

    /**
     * @param {string} session
     */
    async pointer(session) {
        const [sid] = await this.store.chatQuery('ids', { space: SPACE.session, keys: [session] });
        if (sid === null) return null;
        const [s] = await this.store.chatQuery('sessions', { ids: [sid] });
        if (!s || s.tree === null) return null;
        return { tree: s.tree, at: s.at === null ? null : (await this.externalIds([s.at]))[0] };
    }

    /**
     * @param {string} session
     * @returns {Promise<{ length: number, cursor: number } | null>}
     */
    async sessionPosition(session) {
        const sid = await this.sessionId(session);
        if (sid === null) return null;
        const [s] = await this.store.chatQuery('sessions', { ids: [sid] });
        return s ? { length: s.length, cursor: s.cursor ?? 0 } : null;
    }

    /**
     * Creates a session with `from`'s history truncated to `length`, at entry `cursor` (where a tab sharing `from`
     * was). If `from`'s history doesn't contain that position (stale or foreign tab record), `from`'s current position
     * is used.
     * @param {object} p
     * @param {string} p.from
     * @param {number} p.length
     * @param {number} p.cursor
     * @param {string} p.user
     * @returns {Promise<{ ok: true, session: string } | { ok: false, reason: string }>}
     */
    forkSession({ from, length, cursor, user }) {
        const session = newSessionKey();
        return this.serialized(`session:${from}`, async () => {
            const [state] = await this.store.chatQuery('keyStates', { space: SPACE.session, keys: [from] });
            if (state === null || state === 'deleted') return { ok: false, reason: 'unknown session' };
            const [source] = await this.store.chatQuery('sessions', { ids: [state.id] });
            const held = source?.length ?? 0;
            const at = cursor > 0 && cursor <= length && length <= held ? { length, cursor } : { length: held, cursor: source?.cursor ?? held };
            const records = [];
            const ids = await this.actorIds({ user, session }, records);
            const sid = /** @type {bigint} */ (ids.session);
            if (at.length > 0) records.push({ kind: 'sessionFork', session: sid, from: state.id, user: ids.user, ...at, time: this.now() });
            await this.store.commit(records);
            return { ok: true, session };
        });
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<Map<bigint, any>>} a damaged message has only its id and place, and throws for anything else
     *   (engine/damaged.js)
     */
    async stored(ids) {
        const unique = [...new Set(ids)];
        const found = unique.length ? await this.store.chatQuery('messages', { ids: unique }) : [];
        return new Map(found.filter(Boolean).map(m => [m.id, m]));
    }

    /**
     * @param {any[]} stored
     * @param {{ shown?: boolean }} [o] `shown`: for display only. A damaged message is given as `damagedMessage` and one
     *   by a damaged speaker without the speaker's name; both throw otherwise.
     * @returns {Promise<Record<string, any>[]>}
     */
    async decoded(stored, { shown = false } = {}) {
        if (shown && stored.some(s => s.damaged)) {
            const readable = await this.decoded(stored.filter(s => !s.damaged), { shown });
            let next = 0;
            return stored.map(s => (s.damaged ? damagedMessage() : readable[next++]));
        }
        const speakerIds = new Set();
        for (const s of stored) {
            if (s.speaker !== null) speakerIds.add(s.speaker);
            const id = speakerIdOf(s);
            if (id !== null) speakerIds.add(id);
        }
        const speakers = speakerIds.size ? await this.people.speakers([...speakerIds], { shown }) : new Map();
        const messages = stored.map(s => JSON.parse(decodeMessage(s, id => speakers.get(id) ?? null)));
        return resolveAvatars(this.store, messages);
    }

    /**
     * @param {Record<string, any>} content
     * @param {number} time
     * @param {Speaker | null} speaker
     */
    encoded(content, time, speaker) {
        return encodeMessage(withoutResolvedAvatar(content), time, speaker);
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @returns {Promise<bigint[]>}
     */
    async children(tree, parent) {
        if (parent === null) {
            const out = [];
            for (const { group } of await this.store.chatQuery('rootGroups', { tree })) out.push(...await this.listed(tree, null, BigInt(group)));
            return out;
        }
        return this.listed(tree, parent, 0);
    }

    /**
     * All messages of one list, in order: a message's replies, or one opening group of a tree.
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @param {bigint | number} group
     * @returns {Promise<bigint[]>}
     */
    async listed(tree, parent, group) {
        const out = [];
        let after;
        for (;;) {
            const page = await this.store.chatQuery('children', { tree, ...(parent === null ? { group } : { parent }), ...(after === undefined ? {} : { after }), limit: 500 });
            out.push(...page.ids);
            if (!page.more) return out;
            after = page.ids[page.ids.length - 1];
        }
    }

    /**
     * @param {bigint} tree
     */
    async hasFirstMessages(tree) {
        return (await this.store.chatQuery('rootGroups', { tree })).length > 0;
    }

    /**
     * @param {Record<string, any>} content
     * @param {Speaker | null} treeSpeaker
     */
    async speakerFor(content, treeSpeaker) {
        if (content?.is_user === true) return null;
        if (typeof content?.original_avatar === 'string') {
            const found = await this.people.byAvatar([content.original_avatar]);
            const s = found.get(content.original_avatar);
            if (s) return s;
        }
        return treeSpeaker;
    }

    /**
     * @param {Actor} actor
     * @returns {Promise<{ user: bigint | null, session: bigint | null }>}
     */
    async knownActorIds(actor) {
        const [user] = await this.store.chatQuery('ids', { space: SPACE.user, keys: [actor.user] });
        const [session] = actor.session ? await this.store.chatQuery('ids', { space: SPACE.session, keys: [actor.session] }) : [null];
        return { user, session };
    }


    /**
     * @param {object} p
     * @param {string} p.node_id
     * @param {number} [p.offset]
     * @param {number} [p.limit]
     * @returns {Promise<{ selected: number, total: number, swipes: Record<string, any>[] } | null>}
     */
    async swipes({ node_id, offset, limit }) {
        const [id] = await this.messageIds([node_id]);
        const s = id === null ? undefined : (await this.stored([id])).get(id);
        if (!s) return null;
        const [here] = await this.store.chatQuery('ranks', { ids: [id] });
        const from = Math.max(0, offset ?? 0);
        const page = await this.store.chatQuery('children', { tree: s.owner, ...(s.parent === null ? { group: BigInt(here.group) } : { parent: s.parent }), from: from + 1, limit: limit ?? Number(here.total) });
        const window = page.ids;
        const stored = await this.stored(window);
        const decoded = await this.decoded(window.map(x => stored.get(x)), { shown: true });
        const swipes = window.map((x, i) => swipeEntry(this.externalId(stored.get(x)), decoded[i], isItemized(stored.get(x))));
        return { selected: Number(here.rank) - 1, total: Number(here.total), swipes };
    }

    /**
     * @param {bigint} tree
     */
    async firstMessages(tree) {
        const ids = await this.children(tree, null);
        const stored = await this.stored(ids);
        const decoded = await this.decoded(ids.map(id => stored.get(id)), { shown: true });
        return ids.map((id, i) => ({ id, stored: stored.get(id), message: decoded[i] }));
    }

    /**
     * @param {bigint} tree
     * @returns {Promise<(content: Record<string, any>, speaker: bigint | null) => Record<string, any>>} maps a first
     *   message and its stored speaker to its written form
     */
    async startWriter(tree) {
        const greetings = ChatEngine.treeGreetings(await this.cardGreetings(tree));
        return (content, speaker) => linkedToCard(content, greetings, firstMessageCard(tree, speaker));
    }

    /**
     * Re-applies `linkedToCard` to the tree's stored first messages against `greetings`.
     * @param {object} p
     * @param {bigint} p.tree character tree
     * @param {{ id: number, text: string }[]} p.greetings
     * @param {bigint} [p.card] character whose greetings changed
     * @param {Actor} p.actor
     * @param {(message: Record<string, any>) => boolean} [p.only] filter; default all
     * @returns {Promise<number>} number changed
     */
    async relinkStarts({ tree, greetings, actor, only = () => true, card = tree }) {
        const own = [
            ...ChatEngine.treeGreetings(await this.cardGreetings(tree)).filter(g => g.card !== card),
            ...greetings.map(g => ({ card, id: g.id, text: g.text })),
        ];
        const edits = [];
        for (const { message, stored } of await this.firstMessages(tree)) {
            if (stored.damaged || !only(message)) continue;
            const extra = linkedToCard(message, own, firstMessageCard(tree, speakerIdOf(stored))).extra;
            if (JSON.stringify(extra) !== JSON.stringify(message?.extra ?? {})) edits.push({ node_id: this.externalId(stored), patch: { extra } });
        }
        if (!edits.length) return 0;
        const treeSpeaker = (await this.people.speakers([tree])).get(tree) ?? null;
        const done = await this.editMessages({ tree, treeSpeaker, edits, actor, asStart: (content, speaker) => linkedToCard(content, own, firstMessageCard(tree, speaker)) });
        return edits.length - done.rejected.length;
    }

    /**
     * Links only roots whose text matches the new greeting text. Existing origins stay; readers compare text to
     * decide whether a root still holds the current greeting.
     * @param {bigint} card
     * @param {{ id: number, text: string }} greeting
     * @param {Actor} actor
     */
    async linkGreetingMatches(card, greeting, actor) {
        const matches = await this.store.chatQuery('firstMessagesMatchingText', { card, text: greeting.text });
        /** @type {Map<bigint, bigint[]>} */
        const trees = new Map();
        for (const row of matches) {
            if (!trees.has(row.tree)) trees.set(row.tree, []);
            trees.get(row.tree).push(row.id);
        }
        const changed = [];
        for (const [tree, ids] of trees) {
            await this.serialized(tree, async () => {
                if (tree !== card && !(await this.people.members(tree)).some(member => member.id === card)) return;
                const ranks = await this.store.chatQuery('ranks', { ids });
                const stored = await this.stored(ids);
                const decoded = await this.decoded(ids.map(id => stored.get(id)));
                const records = [];
                const { user } = await this.actorIds(actor, records);
                const speakers = await this.people.speakers([card]);
                const group = greetingGroup(tree, card, greeting.id);
                const groupState = await this.store.chatQuery('rootGroup', { tree, group });
                let held = groupState.last !== null && ids.includes(groupState.last);
                for (let i = 0; i < ids.length; i++) {
                    const before = stored.get(ids[i]);
                    const message = decoded[i];
                    if (!before || before.parent !== null || message?.is_user === true || firstMessageCard(tree, speakerIdOf(before)) !== card || message?.mes !== greeting.text) continue;
                    const sameOrigin = message.extra?.greeting_id === greeting.id;
                    if (sameOrigin && held) continue;
                    const next = sameOrigin ? message : linkedToCard(message, [{ card, ...greeting }], card);
                    if (!sameOrigin) records.push(...this.editRecords(before, next, speakers.get(card) ?? null).map(record => ({ ...record, user })));
                    if (!sameOrigin || Number(ranks[i].rank) !== Number(ranks[i].total) || BigInt(ranks[i].group) !== group) {
                        records.push({ kind: 'messagePlace', message: ids[i], group, first: false, user });
                    }
                    held = true;
                    changed.push({ tree, id: ids[i], node: this.externalId(before), from_group: String(ranks[i].group), from_rank: Number(ranks[i].rank), swipe: { ...swipeEntry(this.externalId(before), next, false), greeting: { id: greeting.id, hash: hashGreetingText(greeting.text) } } });
                }
                if (records.length) await this.store.commit(records);
            });
        }
        const positions = changed.length ? await this.store.chatQuery('ranks', { ids: changed.map(row => row.id) }) : [];
        return changed.map((row, i) => ({ ...row, to_group: String(positions[i].group), to_rank: Number(positions[i].rank) }));
    }

    /**
     * Cards whose greetings a tree offers: its character, or the group's current members in order.
     * @param {bigint} tree
     * @returns {Promise<bigint[]>}
     */
    async treeCards(tree) {
        const group = (await this.people.owners([tree])).get(tree)?.group === true;
        if (!group) return [tree];
        return this.people.members ? (await this.people.members(tree)).map(m => m.id) : [];
    }

    /**
     * A tree's openings in card order from the store's counted index: per card
     * greeting, the greeting (or the stored opening holding it) then the openings from it; then openings from no
     * greeting; then other groups. O(log n) per member card; never reads greeting texts.
     * @param {bigint} tree
     * @param {object} [p]
     * @param {bigint[]} [p.ids] stored openings to locate
     * @param {GreetingRef | null} [p.greeting] greeting whose start index to read
     * @param {number} [p.from] first index of `entries`
     * @param {number} [p.limit] number of `entries`
     * @returns {Promise<Openings>}
     */
    async openings(tree, { ids = [], greeting = null, from = 0, limit = 0 } = {}) {
        const cards = await this.treeCards(tree);
        return this.store.chatQuery('openings', { tree, cards, ids, ...(greeting === null ? {} : { greetingCard: greeting.card, greetingId: greeting.id }), from, limit });
    }

    /**
     * @param {Openings} openings
     * @param {bigint} card
     * @returns {number} default epoch; 0 if `card` isn't one of the tree's
     */
    static epochOf(openings, card) {
        return openings.cards.find(c => c.card === card)?.epoch ?? 0;
    }

    /**
     * @param {Openings} openings
     * @returns {GreetingRef | null} the default of the first card with greetings
     */
    static defaultOf(openings) {
        const first = openings.cards.find(c => c.greetings > 0);
        return first && first.default !== null ? { card: first.card, id: first.default } : null;
    }

    /**
     * Page form of `entries`: stored openings with their id (and `greeting` if they hold one), unstored card greetings
     * with `greeting`. Greeting entries carry `written`: when the card last set the greeting text (ms), or null.
     * @param {bigint} tree
     * @param {OpeningEntry[]} entries
     * @returns {Promise<Record<string, any>[]>}
     */
    async openingSwipes(tree, entries) {
        const cards = [...new Set(entries.flatMap(e => ('greeting' in e ? [e.greeting.card] : e.holds ? [e.holds.card] : [])))];
        const speakers = cards.length ? await this.people.speakers(cards, { shown: true }) : new Map();
        const greetingOf = (/** @type {OpeningGreeting} */ g) => ({ id: g.id, hash: hashGreetingText(g.text), avatar: speakers.get(g.card)?.avatar ?? '' });
        const times = cards.length && this.people.greetingTimes ? await this.people.greetingTimes(cards) : new Map();
        const writtenOf = (/** @type {OpeningGreeting} */ g) => times.get(g.card)?.get(g.id) ?? null;
        const ids = entries.flatMap(e => ('node' in e ? [e.node] : []));
        const stored = await this.stored(ids);
        const decoded = await this.decoded(ids.map(id => stored.get(id)), { shown: true });
        const messages = new Map(ids.map((id, i) => [id, decoded[i]]));
        const greetingMessages = await resolveAvatars(this.store, entries.flatMap(e => {
            if (!('greeting' in e)) return [];
            const speaker = speakers.get(e.greeting.card);
            const avatarFields = e.greeting.card === tree || !speaker ? {} : { original_avatar: speaker.avatar, force_avatar: avatarRefString(TYPE.character, speaker.avatar) };
            return [{ name: speaker?.name ?? '', is_user: false, is_system: false, mes: e.greeting.text, extra: { greeting_id: e.greeting.id }, ...avatarFields }];
        }));
        let nextGreeting = 0;
        return entries.map(e => {
            if ('greeting' in e) {
                const o = greetingMessages[nextGreeting++];
                return { ...swipeEntry(/** @type {any} */ (null), o, false), greeting: greetingOf(e.greeting), written: writtenOf(e.greeting) };
            }
            const row = stored.get(e.node);
            const message = messages.get(e.node) ?? {};
            const entry = { ...swipeEntry(this.externalId(row), message, false), is_system: !!message.is_system, greeting: e.holds ? greetingOf(e.holds) : null, ...(e.holds ? { written: writtenOf(e.holds) } : {}) };
            return isItemized(row) ? { ...entry, extra: { ...(entry.extra && typeof entry.extra === 'object' ? entry.extra : {}), [ITEMIZED_PROMPT_FLAG]: true } } : entry;
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Actor} p.actor
     * @param {{ offset?: number, limit?: number }} [p.range]
     */
    async firstMessageSwipes({ tree, actor, range = {} }) {
        const { user, session } = await this.knownActorIds(actor);
        const lands = await this.store.chatQuery('landing', { tree, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
        const landingNode = lands === null ? undefined : (await this.store.chatQuery('path', { tree, at: lands }))[0];
        const chosen = lands === null ? await this.cardChoice(tree, { session, user }) : null;
        const head = await this.openings(tree, { ids: landingNode === undefined ? [] : [landingNode], greeting: chosen });
        let defaultIndex = -1;
        if (lands !== null) {
            defaultIndex = head.places[0] ?? -1;
        } else {
            let start = chosen !== null && chosen.epoch === ChatEngine.epochOf(head, chosen.card) ? head.greeting : null;
            const fallback = start === null ? ChatEngine.defaultOf(head) : null;
            if (fallback !== null) start = (await this.openings(tree, { greeting: fallback })).greeting;
            if (start !== null) defaultIndex = start.index;
        }
        if (defaultIndex < 0) defaultIndex = 0;
        const swipeListHead = { has_saved_chats: head.stored > 0, total: head.total, stored: head.stored, default_index: defaultIndex };
        const width = Number.isInteger(range.limit) ? /** @type {number} */ (range.limit) : 11;
        const from = Number.isInteger(range.offset) ? Math.max(0, /** @type {number} */ (range.offset)) : Math.max(0, defaultIndex - Math.floor(width / 2));
        const to = Math.min(head.total, from + width);
        const page = to > from ? (await this.openings(tree, { from, limit: to - from })).entries : [];
        return { ...swipeListHead, offset: from, swipes: await this.openingSwipes(tree, page) };
    }

    /**
     * The card greeting selected at the tree's root: the session's selection, else the user's, else anyone's, as for
     * any message's replies (`rootGreeting`). Stored as `epoch * 2^32 + id + 1` (0 = tree default); a choice no
     * longer holds once its greeting leaves its card or its card's default epoch changes.
     * @param {bigint} tree
     * @param {{ session: bigint | null, user: bigint | null }} who
     * @returns {Promise<(GreetingRef & { epoch: number }) | null>} null for the default, or when a stored opening or
     *   nothing is selected there
     */
    async cardChoice(tree, { session, user }) {
        const chosen = await this.store.chatQuery('rootGreeting', { tree, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
        const value = chosen === null || chosen === undefined ? 0 : Number(chosen.index);
        if (value === 0) return null;
        return { card: BigInt(chosen.card), id: (value % EPOCH) - 1, epoch: Math.floor(value / EPOCH) };
    }

    /**
     * @param {bigint} tree
     * @param {Actor} actor
     * @returns {Promise<string | null>}
     */
    async landingOf(tree, actor) {
        const { user, session } = await this.knownActorIds(actor);
        const lands = await this.store.chatQuery('landing', { tree, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
        return lands === null ? null : (await this.externalIds([lands]))[0];
    }

    /**
     * The actor's landing line below message `below`, in page form (`sent`).
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.below null for the whole line
     * @param {Actor} p.actor
     * @returns {Promise<{ below: string | null, messages: Record<string, any>[] }>} `below` null (whole line) if the line
     *   doesn't contain `below`
     */
    async lineBelow({ tree, below, actor }) {
        const { user, session } = await this.knownActorIds(actor);
        const lands = await this.store.chatQuery('landing', { tree, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
        const ids = lands === null ? [] : /** @type {bigint[]} */ (await this.store.chatQuery('path', { tree, at: lands }));
        const [belowId] = below === null ? [null] : await this.messageIds([below]);
        const from = belowId === null ? -1 : ids.indexOf(belowId);
        return { below: from < 0 ? null : below, messages: (await this.sent(tree, ids.slice(from + 1))).messages };
    }

    /**
     * @param {bigint} tree
     * @param {bigint} user
     * @param {bigint} session
     * @returns {Promise<object[]>} records placing the session at its landing spot; empty if it already has a place
     */
    async placeRecords(tree, user, session) {
        if (await this.store.chatQuery('sessionInTree', { session, tree }) !== null) return [];
        const lands = await this.store.chatQuery('landing', { tree, session, user });
        return [lands === null ? { kind: 'pointerRoot', session, user, tree, time: this.now() } : { kind: 'pointerMove', session, user, target: lands }];
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Speaker | null} p.treeSpeaker
     * @param {Record<string, any> | Record<string, any>[]} p.contents
     * @param {InsertPosition} [p.insertAt] position of the first opening; the rest follow in order (with `from`, each
     *   is a version of that opening)
     * @param {Actor} p.actor
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     * @param {string} [p.keep] actor session whose view must not change; if it has no place in the tree it is pinned to
     *   its current landing spot, since new openings could move it
     * @returns {Promise<{ ok: true, node_ids: (string | null)[], added: number, total: number }>}
     */
    addFirstMessages({ tree, treeSpeaker, contents, insertAt = LAST, actor, writer = null, keep }) {
        return this.serialized(tree, async () => {
            const list = Array.isArray(contents) ? contents : [contents];
            /** @type {object[]} */
            const records = [];
            const { user, session } = await this.actorIds({ user: actor.user, session: keep ?? null }, records);
            if (session !== null) records.push(...await this.placeRecords(tree, user, session));
            const rows = await this.firstMessages(tree);
            const placing = new Placement(this, tree, { user, session: null }, records);
            /** @type {(bigint | null)[]} */
            const ids = [];
            const now = this.now();
            let added = 0;
            const greetings = ChatEngine.treeGreetings(await this.cardGreetings(tree));
            const placed = await this.placer(insertAt, user, null);
            for (const given of list) {
                const speaker = await this.speakerFor(given, treeSpeaker);
                const card = firstMessageCard(tree, speaker?.id ?? null);
                const content = await authoredContent(null, await this.greetingDated(linkedToCard(given, greetings, card), card), writer);
                if (!String(content?.mes ?? '').trim()) {
                    ids.push(null);
                    continue;
                }
                const time = now + added;
                const { id, made } = await placing.add(null, await this.identityOf(content, speaker?.id ?? null, []),
                    () => this.newMessageRecords(records, tree, null, content, speaker, { time, session: null, user, sendKey: null }));
                ids.push(id);
                if (!made) continue;
                records.push(...('last' in insertAt ? await this.rootPlacement(tree, id, content, speaker?.id ?? null, user, null, false) : placed(id)));
                added++;
            }
            await placing.finish();
            if (added) await this.store.commit(records);
            const external = await this.externalIds(ids.filter(id => id !== null));
            let at = 0;
            return { ok: true, node_ids: ids.map(id => (id === null ? null : external[at++])), added, total: rows.length + added };
        });
    }

    /**
     * Stored form of a new message: authorship (`authoredContent`); for a first message also `linkedToCard` and
     * `greetingDated`.
     * @param {bigint} tree
     * @param {bigint | null} parent null for a first message
     * @param {Record<string, any>} given
     * @param {Speaker | null} treeSpeaker
     * @param {TreeGreeting[]} greetings read only for a first message
     * @param {import('./message-authorship.js').MessageWriter | null} writer
     */
    async contentToStore(tree, parent, given, treeSpeaker, greetings, writer) {
        if (parent !== null) return authoredContent(null, given, writer);
        const card = firstMessageCard(tree, (await this.speakerFor(given, treeSpeaker))?.id ?? null);
        return authoredContent(null, await this.greetingDated(linkedToCard(given, greetings, card), card), writer);
    }

    /**
     * Dates an opening that holds a greeting of `card` with the greeting's text write time. Unchanged if it holds none
     * or the time is unknown.
     * @param {Record<string, any>} content
     * @param {bigint} card
     * @returns {Promise<Record<string, any>>}
     */
    async greetingDated(content, card) {
        if (content?.extra?.greeting_hash === undefined || !this.people.greetingTimes) return content;
        const ms = (await this.people.greetingTimes([card])).get(card)?.get(content.extra.greeting_id);
        return ms === undefined ? content : { ...content, send_date: new Date(ms).toISOString() };
    }

    /**
     * Pushes the records for a new message, excluding its list place.
     * @param {object[]} records
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @param {Record<string, any>} content from `contentToStore`
     * @param {Speaker | null} speaker
     * @param {{ time: number, session: bigint | null, user: bigint, sendKey: Buffer | null }} at
     * @returns {bigint} new message id
     */
    newMessageRecords(records, tree, parent, content, speaker, { time, session, user, sendKey }) {
        const id = this.next.message++;
        records.push(...messageRecords(id, this.encoded(content, time, speaker), { parent, owner: tree, time, session, user, sendKey }));
        this.keyNew(records, id);
        return id;
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Speaker | null} p.treeSpeaker
     * @param {string | null} p.after
     * @param {Record<string, any>[]} p.contents
     * @param {(string | null)[]} [p.sendKeys]
     * @param {(StateOp[] | null | undefined)[]} [p.changes]
     * @param {number} [p.author]
     * @param {string | null} [p.ref]
     * @param {InsertPosition} [p.insertAt] position of the first message among its alternatives
     * @param {Actor} p.actor
     * @param {{ owner: DraftOwner } & DraftSave | null} [p.draftSent] draft being sent; the sent text is removed from the
     *   draft, concurrent edits elsewhere are kept
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     * @param {(import('./message-authorship.js').MessageWriter | null | undefined)[]} [p.writers] per-message override of
     *   `writer`
     * @returns {Promise<{ ok: boolean, reason?: string, node_ids: string[], already_stored?: string[] }>}
     */
    appendMessages({ tree, treeSpeaker, after, contents, sendKeys = [], changes = [], author = AUTHOR.user, ref = null, insertAt = LAST, actor, draftSent = null, writer = null, writers = [] }) {
        const lorebooks = changes.flatMap(ops => (Array.isArray(ops) ? ops : [])).filter(op => op?.key === WORLD_INFO).map(op => op.value);
        return this.serialized(tree, () => this.withWorldLinks(lorebooks, async link => {
            /** @type {object[]} */
            const records = [];
            let cursor = null;
            if (after !== null) {
                [cursor] = await this.messageIds([after]);
                const s = cursor === null ? null : (await this.stored([cursor])).get(cursor);
                if (!s || s.owner !== tree) return { ok: false, reason: 'unknown anchor', node_ids: [] };
            }
            const { user, session } = await this.actorIds(actor, records);
            const placed = await this.placer(insertAt, user, session);
            const placing = new Placement(this, tree, { user, session }, records);
            const keys = sendKeys.map(k => (typeof k === 'string' && k !== '' ? Buffer.from(k, 'utf8') : null));
            const present = keys.filter(k => k !== null);
            const sent = present.length ? await this.store.chatQuery('sent', { owner: tree, keys: present }) : [];
            const sentBy = new Map(present.map((k, i) => [k.toString('utf8'), sent[i]]));
            const ids = [];
            const already = [];
            const now = this.now();
            /** @type {Map<string, string> | null} */
            let state = null;
            const greetings = cursor === null ? ChatEngine.treeGreetings(await this.cardGreetings(tree)) : [];
            for (const [i, given] of contents.entries()) {
                const key = keys[i];
                const stored = key ? sentBy.get(key.toString('utf8')) ?? null : null;
                if (stored !== null) {
                    ids.push(stored);
                    already.push(stored);
                    cursor = stored;
                    state = null;
                    continue;
                }
                const content = await this.contentToStore(tree, cursor, given, treeSpeaker, greetings, writers[i] ?? writer);
                state ??= await this.stateMap(tree, cursor);
                const produced = await linkedChanges(producedChanges(changes[i], state), link, records);
                const speaker = await this.speakerFor(content, treeSpeaker);
                const time = now + i;
                const parent = cursor;
                const { id, made } = await placing.add(parent, await this.identityOf(content, speaker?.id ?? null, produced),
                    () => this.newMessageRecords(records, tree, parent, content, speaker, { time, session, user, sendKey: key }));
                if (!made) {
                    if (session !== null && i === contents.length - 1) records.push(...this.moveTo(session, user, cursor, id));
                    ids.push(id);
                    cursor = id;
                    state = null;
                    continue;
                }
                if (i === 0 && after === null && 'last' in insertAt) records.push(...await this.rootPlacement(tree, id, content, speaker?.id ?? null, user, session, false));
                else if (i === 0) records.push(...placed(id));
                for (const c of produced) {
                    /** @type {Record<string, unknown>} */
                    const r = { kind: 'stateChange', id: this.next.change++, message: id, time, author: author | PRODUCED, key: c.key, user };
                    if (ref !== null) r.ref = ref;
                    if (session !== null) r.session = session;
                    if (c.json !== null) r.value = c.json;
                    records.push(r);
                }
                ids.push(id);
                cursor = id;
            }
            const end = ids.at(-1);
            const made = end !== undefined && records.some(r => /** @type {any} */ (r).kind === 'messageAppend' && /** @type {any} */ (r).id === end) ? end : null;
            await this.inDraftLanes(tree, made === null || draftSent === null ? [] : [draftSent.owner], async () => {
                if (made !== null && draftSent !== null) {
                    const base = baseOf(draftSent.text, draftSent.changes);
                    const now = await this.draftAt(draftSent.owner);
                    const record = base === null ? null : draftRecord(draftSent.owner, now, draftAfterSend(base, now.text, draftSent.text), { user, ...(session === null ? {} : { session }) }, draftSent);
                    if (record !== null) records.push(record);
                }
                await placing.finish();
                if (records.length) await this.store.commit(records);
            });
            const external = await this.externalIds(ids);
            const appendedIds = { ok: true, node_ids: external };
            if (already.length) appendedIds.already_stored = already.map(id => external[ids.indexOf(id)]);
            return appendedIds;
        }));
    }

    /**
     * @param {bigint} tree
     * @returns {Promise<CardGreetings>}
     */
    async cardGreetings(tree) {
        if (!this.people.greetingModel) return NO_GREETINGS;
        const group = (await this.people.owners([tree])).get(tree)?.group === true;
        const characters = group ? (this.people.members ? (await this.people.members(tree)).map(m => m.id) : []) : [tree];
        const speakers = await this.people.speakers(characters);
        /** @type {CardGreetings} */
        const card = { greetings: [], ids: [], cards: [], avatars: [], epochs: [], defaultAt: null };
        let first = true;
        for (const character of characters) {
            const model = await this.people.greetingModel(character);
            if (!model || model.greetings.length === 0) continue;
            const speaker = speakers.get(character);
            const avatarFields = character === tree || !speaker ? {} : { original_avatar: speaker.avatar, force_avatar: avatarRefString(TYPE.character, speaker.avatar) };
            if (first) {
                const at = model.greetings.findIndex(g => g.id === model.defaultId);
                card.defaultAt = at < 0 ? null : card.ids.length + at;
                first = false;
            }
            for (const g of model.greetings) {
                card.greetings.push({ name: speaker?.name ?? '', is_user: false, is_system: false, mes: g.text, extra: {}, ...avatarFields });
                card.ids.push(g.id);
                card.cards.push(character);
                card.avatars.push(speaker?.avatar ?? '');
                card.epochs.push(model.defaultEpoch ?? 0);
            }
        }
        return card;
    }

    /**
     * @param {CardGreetings} card
     * @returns {TreeGreeting[]}
     */
    static treeGreetings(card) {
        return card.ids.map((id, k) => ({ card: card.cards[k], id, text: card.greetings[k].mes }));
    }

    /**
     * @param {CardGreetings} card
     * @param {GreetingRef} greeting
     * @returns {number} index in `card`, or -1
     */
    static greetingAt(card, greeting) {
        return card.ids.findIndex((id, k) => id === greeting.id && card.cards[k] === greeting.card);
    }

    /**
     * A sibling with `identity` (`contentProbe`) other than `self`: a stored message, or at the root an unstored card
     * greeting (authored by its character).
     * @param {bigint} tree
     * @param {bigint | null} parent null for a first message
     * @param {string} identity
     * @param {{ node?: bigint, greeting?: GreetingRef }} self the alternative being edited
     * @returns {Promise<SameSwipe | null>}
     */
    async sameSwipe(tree, parent, identity, self) {
        const node = (await this.sameMessages(tree, parent, identity)).find(id => id !== self.node);
        if (node !== undefined) return { node };
        return parent === null ? this.sameGreeting(tree, identity, self) : null;
    }

    /**
     * An unstored card greeting other than `self` with `identity`; greetings have no state changes.
     * @param {bigint} tree
     * @param {string} identity
     * @param {{ greeting?: GreetingRef }} self
     * @returns {Promise<SameSwipe | null>}
     */
    async sameGreeting(tree, identity, self) {
        const card = await this.cardGreetings(tree);
        const isSelf = (/** @type {number} */ k) => self.greeting !== undefined && card.ids[k] === self.greeting.id && card.cards[k] === self.greeting.card;
        const keys = await this.identityKeys(card.greetings.map((g, i) => contentProbe(g, card.cards[i], [])));
        const k = keys.findIndex((key, i) => key === identity && !isSelf(i));
        if (k < 0) return null;
        const held = await this.store.chatQuery('standin', { tree, group: greetingGroup(tree, card.cards[k], card.ids[k]) });
        return held !== null ? null : { greeting: { card: card.cards[k], id: card.ids[k] }, epoch: card.epochs[k] };
    }

    /**
     * @param {bigint} tree
     * @param {SameSwipe} same
     * @returns {Promise<{ node_id: string } | { greeting_id: number, avatar?: string }>} `avatar` is set for a greeting
     *   of a character other than the tree's
     */
    async sameNamed(tree, same) {
        if ('node' in same) return { node_id: /** @type {string} */ ((await this.externalIds([same.node]))[0]) };
        if (same.greeting.card === tree) return { greeting_id: same.greeting.id };
        const avatar = (await this.people.speakers([same.greeting.card])).get(same.greeting.card)?.avatar;
        return { greeting_id: same.greeting.id, ...(avatar === undefined ? {} : { avatar }) };
    }

    /**
     * Records making the session show `same` and the line below it.
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @param {SameSwipe} same
     * @param {bigint} user
     * @param {bigint} session
     */
    async showRecords(tree, parent, same, user, session) {
        if ('node' in same) return this.selectRecords(tree, parent, same.node, user, session);
        return this.choiceRecords(tree, same.greeting, same.epoch, user, session);
    }

    /**
     * Stores an unstored card greeting as an opening: written via `contentToStore` like a page-sent first message, and
     * placed as `appendMessages` does.
     * @param {bigint} tree
     * @param {Speaker | null} treeSpeaker
     * @param {GreetingRef} greeting
     * @param {bigint} user
     * @param {bigint} session
     * @param {import('./message-authorship.js').MessageWriter | null} writer
     * @param {Placement} placing the commit's placement
     * @returns {Promise<bigint>} opening id
     */
    async storedGreeting(tree, treeSpeaker, greeting, user, session, writer, placing) {
        const records = placing.records;
        const card = await this.cardGreetings(tree);
        const k = ChatEngine.greetingAt(card, greeting);
        if (k < 0) throw new Error(`no greeting ${greeting.id} of character ${greeting.card}`);
        const given = storedForm(card.greetings[k]);
        const greetings = ChatEngine.treeGreetings(card);
        const content = await this.contentToStore(tree, null, { ...given, extra: { ...given.extra, greeting_id: greeting.id } }, treeSpeaker, greetings, writer);
        const speaker = await this.speakerFor(content, treeSpeaker);
        const { id, made } = await placing.add(null, await this.identityOf(content, speaker?.id ?? null, []),
            () => this.newMessageRecords(records, tree, null, content, speaker, { time: this.now(), session, user, sendKey: null }));
        if (made) records.push(...await this.rootPlacement(tree, id, content, speaker?.id ?? null, user, session, false));
        return id;
    }

    /**
     * For unstored `content` being typed under `after` (null: a first message over the greeting it names, if any):
     * if a sibling already has that text, shows it in the session, unless `typing`.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Speaker | null} p.treeSpeaker
     * @param {string | null} p.after
     * @param {Record<string, any>} p.content
     * @param {boolean} p.typing
     * @param {Actor} p.actor
     * @returns {Promise<{ node_id: string } | { greeting_id: number, avatar?: string } | null>} the sibling with that text
     */
    showSameSwipe({ tree, treeSpeaker, after, content, typing, actor }) {
        return this.serialized(tree, async () => {
            if (typeof content?.mes !== 'string') return null;
            const parent = after === null ? null : (await this.messageOf(tree, after))?.id;
            if (parent === undefined) return null;
            const greetingId = content?.extra?.greeting_id;
            const speaker = (await this.speakerFor(content, treeSpeaker))?.id ?? null;
            const self = parent === null && Number.isInteger(greetingId) ? { greeting: { card: firstMessageCard(tree, speaker), id: greetingId } } : {};
            const same = await this.sameSwipe(tree, parent, await this.identityOf(content, speaker, []), self);
            if (same === null) return null;
            if (!typing) {
                const records = [];
                const { user, session } = await this.actorIds(actor, records);
                if (session === null) throw new Error('showSameSwipe requires a session');
                records.push(...await this.showRecords(tree, parent, same, user, session));
                if (records.length) await this.store.commit(records);
            }
            return this.sameNamed(tree, same);
        });
    }

    /**
     * What typed text will be sent after: the session's landing message; at the root, the shown opening (stored or a
     * card greeting); else the root.
     * @param {{ tree: bigint, actor: Actor }} p
     * @returns {Promise<DraftOwner>}
     */
    async endOwner({ tree, actor }) {
        const { user, session } = await this.knownActorIds(actor);
        const lands = await this.store.chatQuery('landing', { tree, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
        if (lands !== null) return { message: lands };
        const [defaultGreeting] = /** @type {Record<string, any>[]} */ ((await this.firstMessageSwipes({ tree, actor, range: { limit: 1 } })).swipes);
        if (typeof defaultGreeting?.node_id === 'string') {
            const [id] = await this.messageIds([defaultGreeting.node_id]);
            if (id !== null) return { message: id };
        }
        if (!Number.isInteger(defaultGreeting?.extra?.greeting_id)) return { tree };
        const avatar = defaultGreeting.original_avatar;
        const speaker = typeof avatar === 'string' ? (await this.people.byAvatar([avatar])).get(avatar)?.id ?? null : null;
        return { tree: firstMessageCard(tree, speaker), greeting: defaultGreeting.extra.greeting_id };
    }

    /**
     * Runs `write` also holding the lanes of other trees that share the drafts it writes (a member's greeting draft is
     * shared by the member's chats and every group chat).
     * @template T
     * @param {bigint} tree lane already held
     * @param {(DraftOwner | null)[]} owners
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    inDraftLanes(tree, owners, write) {
        const lanes = [...new Set(owners.flatMap(o => (o === null || 'message' in o || o.tree === tree ? [] : [o.tree])))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        return lanes.reduceRight((/** @type {() => Promise<T>} */ inner, lane) => () => this.serialized(lane, inner), write)();
    }

    /**
     * @param {DraftOwner} owner
     * @returns {Promise<string>} '' if none
     */
    async draftOf(owner) {
        return (await this.draftAt(owner)).text;
    }

    /**
     * @param {DraftOwner} owner
     * @returns {Promise<{ text: string, version: bigint | null }>} text is '' if none
     */
    async draftAt(owner) {
        return (await this.store.chatQuery('draft', owner)) ?? { text: '', version: null };
    }

    /**
     * Applies the save's changes onto the current draft (`mergeDraft`), keeping concurrent edits; an already-applied
     * save is a no-op.
     * @param {{ tree: bigint, owner: DraftOwner, save: DraftSave, actor: Actor }} p tree: chat being typed in
     * @returns {Promise<string | null>} resulting draft; null if the changes don't apply to the save's text
     */
    saveDraft({ tree, owner, save, actor }) {
        const base = baseOf(save.text, save.changes);
        if (base === null) return Promise.resolve(null);
        return this.serialized(tree, async () => {
            return await this.inDraftLanes(tree, [owner], async () => {
                /** @type {object[]} */
                const records = [];
                const { user, session } = await this.actorIds(actor, records);
                const now = await this.draftAt(owner);
                const draft = mergeDraft(base, now.text, save.text);
                const record = draftRecord(owner, now, draft, { user, ...(session === null ? {} : { session }) }, save);
                if (record !== null) await this.store.commit([...records, record]);
                return draft;
            });
        });
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} at
     */
    async stateMap(tree, at) {
        const state = await this.resolvedState(await this.store.chatQuery('state', { tree, ...(at === null ? {} : { at }) }));
        return new Map(state.map(e => [e.field, e.json]));
    }

    /**
     * `greetingGroup` of the opening's greeting (character from `firstMessageCard`); 0n for no greeting.
     * @param {bigint} tree
     * @param {Record<string, any>} content
     * @param {bigint | null} speaker stored speaker id
     * @returns {Promise<bigint>}
     */
    async openingGroup(tree, content, speaker) {
        const greetingId = content?.extra?.greeting_id;
        const card = firstMessageCard(tree, speaker);
        if (!Number.isInteger(greetingId) || (card === tree && (await this.owner(tree)).group)) return 0n;
        return greetingGroup(tree, card, greetingId);
    }

    /**
     * Whether an edit moves an opening: to another greeting group, or into the greeting-holder slot by starting to hold
     * its greeting.
     * @param {bigint} tree
     * @param {Record<string, any>} before
     * @param {Record<string, any>} after
     * @param {bigint | null} speakerBefore
     * @param {bigint | null} speakerAfter
     */
    async regrouped(tree, before, after, speakerBefore, speakerAfter) {
        const group = await this.openingGroup(tree, after, speakerAfter);
        if (group !== await this.openingGroup(tree, before, speakerBefore)) return true;
        if (group === 0n) return false;
        const card = firstMessageCard(tree, speakerAfter);
        const text = ChatEngine.treeGreetings(await this.cardGreetings(tree)).find(g => g.card === card && g.id === after.extra.greeting_id)?.text;
        return text !== undefined && after.mes === text && before.mes !== text;
    }

    /**
     * Places a new or regrouped opening last in its greeting group; the store puts that right before the greeting
     * holder unless it is the holder (`messagePlace`). Openings from no greeting go last in group 0.
     * @param {bigint} tree
     * @param {bigint} id
     * @param {Record<string, any>} content
     * @param {bigint | null} speaker stored speaker id
     * @param {bigint} user
     * @param {bigint | null} session
     * @param {boolean} moving regroup of an already placed opening; group 0 then needs a record too
     * @returns {Promise<object[]>}
     */
    async rootPlacement(tree, id, content, speaker, user, session, moving) {
        const group = await this.openingGroup(tree, content, speaker);
        if (group === 0n && !moving) return [];
        return [{ kind: 'messagePlace', message: id, first: false, group, user, ...(session === null ? {} : { session }) }];
    }

    /**
     * Returns a placer for successive messages: the first at `insertAt`, each later one right after the previous; with
     * `from`, each is a version of that message (placed where the store puts versions).
     * @param {InsertPosition} insertAt
     * @param {bigint} user
     * @param {bigint | null} session
     * @returns {Promise<(id: bigint) => object[]>}
     */
    async placer(insertAt, user, session) {
        if ('last' in insertAt) return () => [];
        if ('from' in insertAt) {
            const [origin] = await this.messageIds([insertAt.from]);
            if (origin === null) throw new PlaceError(`no message ${insertAt.from}`);
            return id => [{ kind: 'messagePlace', message: id, first: false, from: origin, user, ...(session === null ? {} : { session }) }];
        }
        /** @type {bigint | null} */
        let after = null;
        if ('after' in insertAt) {
            [after] = await this.messageIds([insertAt.after]);
            if (after === null) throw new PlaceError(`no message ${insertAt.after}`);
        }
        let first = !('after' in insertAt);
        return id => {
            const record = { kind: 'messagePlace', message: id, first, user, ...(after === null ? {} : { after }), ...(session === null ? {} : { session }) };
            after = id;
            first = false;
            return [record];
        };
    }

    /**
     * @param {bigint} session
     * @param {bigint} user
     * @param {bigint | null} fork
     * @param {bigint} reply
     */
    moveTo(session, user, fork, reply) {
        /** @type {Record<string, unknown>} */
        const choice = { kind: 'forkSelection', reply, session, user };
        if (fork !== null) choice.message = fork;
        return [choice, { kind: 'pointerMove', session, user, target: reply }];
    }

    /**
     * @param {object[]} probes `contentProbe` results, or `{ message }` for stored messages
     * @returns {Promise<string[]>}
     */
    async identityKeys(probes) {
        if (!probes.length) return [];
        /** @type {(Uint8Array | null)[]} */
        const found = await this.store.chatQuery('identities', { probes });
        return found.map(b => (b === null ? /** @type {any} */ (null) : Buffer.from(b).toString('latin1')));
    }

    /**
     * @param {Parameters<typeof contentProbe>} probe
     * @returns {Promise<string>}
     */
    async identityOf(...probe) {
        return (await this.identityKeys([contentProbe(...probe)]))[0];
    }

    /**
     * @param {bigint[]} ids stored messages
     * @returns {Promise<string[]>}
     */
    identities(ids) {
        return this.identityKeys(ids.map(message => ({ message })));
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} parent null for the tree's openings
     * @param {string} identity
     * @returns {Promise<bigint[]>} stored children of `parent` with `identity`
     */
    sameMessages(tree, parent, identity) {
        return this.store.chatQuery('sameMessages', { tree, ...(parent === null ? {} : { parent }), identity: Buffer.from(identity, 'latin1') });
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<(string | null)[]>}
     */
    async externalIds(ids) {
        const stored = await this.stored(ids);
        return ids.map(id => {
            const s = stored.get(id);
            return s ? this.externalId(s) : null;
        });
    }

    /**
     * Records turning `stored` (from the `messages` query) into `content`; each is based on the field version read, so
     * concurrent edits conflict (`Conflict` in engine/changes.js).
     * @param {any} stored
     * @param {Record<string, any>} content
     * @param {Speaker | null} speaker
     */
    editRecords(stored, content, speaker) {
        const id = stored.id;
        const before = new Map(stored.values.map(v => [v.field, v.json]));
        const beforeTimes = new Map(stored.times.map(t => [t.field, t.delta]));
        const beforeText = stored.texts.find(t => t.field === TOP.mes)?.text;
        const enc = this.encoded(content, stored.time, speaker);
        const records = [];
        if (enc.flags !== stored.flags) enc.values.set(META.flags, JSON.stringify(enc.flags));
        const appendSpeaker = stored.speaker;
        if (enc.speaker !== appendSpeaker) enc.values.set(META.speaker, JSON.stringify(enc.speaker === null ? null : Number(enc.speaker)));
        const storedName = before.has(META.nameFromSpeaker) ? null : stored.texts.find(t => t.field === TOP.name)?.text ?? stored.name;
        if (enc.name === null && storedName !== null) enc.values.set(META.nameFromSpeaker, 'true');
        if (enc.name !== null && enc.name !== storedName) records.push({ kind: 'textValue', message: id, field: TOP.name, text: enc.name });
        const textNow = (enc.flags >>> 8 & 3) === 0 ? enc.text : undefined;
        if (textNow !== beforeText) {
            if (textNow === undefined) records.push({ kind: 'valueDelete', message: id, field: TOP.mes });
            else if (beforeText === undefined) records.push({ kind: 'textValue', message: id, field: TOP.mes, text: textNow });
            else records.push({ kind: 'textEdit', message: id, field: TOP.mes, ...textEdit(beforeText, textNow) });
        }
        for (const [field, json] of enc.values) {
            if (before.get(field) !== json) records.push({ kind: 'jsonValue', message: id, field, json });
        }
        for (const field of before.keys()) {
            if (!enc.values.has(field)) records.push({ kind: 'valueDelete', message: id, field });
        }
        for (const [field, delta] of enc.times) {
            if (beforeTimes.get(field) !== delta) records.push({ kind: 'messageTime', message: id, field, delta });
        }
        for (const field of beforeTimes.keys()) {
            if (!enc.times.has(field) && !enc.values.has(field)) records.push({ kind: 'valueDelete', message: id, field });
        }
        const versions = new Map([...stored.texts, ...stored.values, ...stored.times].map(v => [v.field, v.version]));
        return records.map(r => ({ ...r, basis: versions.get(r.field) ?? null }));
    }

    /**
     * Merges `s`, edited to match `same`, into it (`Placement.merge`). If `same` is an unstored card greeting, it is
     * stored first when `s` has children or bookmarks; otherwise `s` is deleted and the session shows the greeting.
     * Afterward the session shows `same` with the line it showed below `s`.
     * @param {Placement} placing
     * @param {bigint} tree
     * @param {Speaker | null} treeSpeaker
     * @param {any} s edited stored message
     * @param {SameSwipe} same
     * @param {{ user: bigint, session: bigint }} who
     * @param {import('./message-authorship.js').MessageWriter | null} writer
     * @returns {Promise<SameSwipe>} merge target
     */
    async mergeEdited(placing, tree, treeSpeaker, s, same, { user, session }, writer) {
        const records = placing.records;
        /** @type {bigint} */
        let target;
        if ('node' in same) target = same.node;
        else {
            if (!(await placing.kids(s.id)).size && !(await this.store.chatQuery('bookmarksAt', { message: s.id })).length) {
                records.push(...await this.showRecords(tree, s.parent, same, user, session));
                placing.remove(s.id);
                return same;
            }
            target = await this.storedGreeting(tree, treeSpeaker, same.greeting, user, session, writer, placing);
        }
        const path = await this.currentPath(tree, session);
        await placing.merge(s.id, target);
        const at = path?.indexOf(s.id) ?? -1;
        const shown = [target, ...(path !== null && at >= 0 ? path.slice(at + 1) : []).map(m => placing.survivor(m))];
        if (shown.length === 1 && 'node' in same) records.push(...await this.selectRecords(tree, s.parent, target, user, session));
        else {
            records.push(this.moveTo(session, user, s.parent, target)[0]);
            for (let i = 1; i < shown.length; i++) records.push(this.moveTo(session, user, shown[i - 1], shown[i])[0]);
            records.push({ kind: 'pointerMove', session, user, target: shown[shown.length - 1] });
        }
        return { node: target };
    }

    /**
     * An edit giving a message the identity of a sibling (or of an unstored card greeting) isn't stored: if `finished`
     * the message is merged into it (`mergeEdited`), otherwise the edit is rejected.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Speaker | null} p.treeSpeaker
     * @param {{ node_id: string, content?: Record<string, any>, patch?: Record<string, any>, unset?: string[], changes?: StateOp[] | null, finished?: boolean }[]} p.edits
     * @param {number} [p.author]
     * @param {string | null} [p.ref]
     * @param {Actor} p.actor
     * @param {((content: Record<string, any>, speaker: bigint | null) => Record<string, any>) | null} [p.asStart]
     *   overrides how first messages are written (default: against the stored card)
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     */
    editMessages({ tree, treeSpeaker, edits, author = AUTHOR.user, ref = null, actor, asStart = null, writer = null }) {
        const lorebooks = edits.flatMap(e => (Array.isArray(e.changes) ? e.changes : [])).filter(op => op?.key === WORLD_INFO).map(op => op.value);
        return this.serialized(tree, () => this.withWorldLinks(lorebooks, async link => {
            /** @type {object[]} */
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            const placing = new Placement(this, tree, { user, session }, records);
            const ids = await this.messageIds(edits.map(e => String(e.node_id ?? '')));
            const stored = await this.stored(ids.filter(id => id !== null));
            const decoded = new Map((await this.decoded([...stored.values()])).map((d, i) => [[...stored.keys()][i], d]));
            let applied = 0;
            const rejected = [];
            /** @type {{ node_id: string, same: SameSwipe }[]} */
            const went = [];
            const roots = new Set();
            for (const [i, edit] of edits.entries()) {
                const id = ids[i];
                const s = id === null ? undefined : stored.get(id);
                if (id === null || !s || s.owner !== tree || placing.gone(id)) {
                    rejected.push({ node_id: edit.node_id, reason: 'unknown node' });
                    continue;
                }
                const now = /** @type {Record<string, any>} */ (decoded.get(id));
                const patched = patchedContent(now, edit);
                const started = patched !== null && s.parent === null ? (asStart ?? await this.startWriter(tree))(patched, (await this.speakerFor(patched, treeSpeaker))?.id ?? null) : patched;
                const next = started === null ? null : await authoredContent(now, started, writer);
                if (next === null) {
                    rejected.push({ node_id: edit.node_id, reason: 'no content' });
                    continue;
                }
                const unchanged = JSON.stringify(now) === JSON.stringify(next);
                if (!unchanged && typeof now.mes === 'string' && now.mes.length > 0 && (next.mes ?? '') === '') {
                    rejected.push({ node_id: edit.node_id, reason: 'refused to blank stored text' });
                    continue;
                }
                const produced = await linkedChanges(producedChanges(edit.changes, await this.stateMap(tree, id)), link, records);
                const speaker = await this.speakerFor(next, treeSpeaker);
                const [before] = await placing.storedKeys([id]);
                const key = await this.identityOf(next, speaker?.id ?? null, produced, id);
                const parent = await placing.parentOf(id);
                /** @type {SameSwipe | null} */
                let same = null;
                if (key !== before) {
                    const node = await placing.match(parent, key, id);
                    same = node !== null ? { node } : parent === null ? await this.sameGreeting(tree, key, {}) : null;
                }
                if (same !== null) {
                    if (edit.finished !== true || session === null) {
                        rejected.push({ node_id: edit.node_id, reason: 'an alternative with this text already exists', same: await this.sameNamed(tree, same) });
                        continue;
                    }
                    went.push({ node_id: edit.node_id, same: await this.mergeEdited(placing, tree, treeSpeaker, s, same, { user, session }, writer) });
                    continue;
                }
                for (const c of produced) {
                    /** @type {Record<string, unknown>} */
                    const r = { kind: 'stateChange', id: this.next.change++, message: id, time: this.now(), author: author | PRODUCED, key: c.key, user };
                    if (ref !== null) r.ref = ref;
                    if (session !== null) r.session = session;
                    if (c.json !== null) r.value = c.json;
                    records.push(r);
                }
                await placing.edited(id, key);
                if (unchanged) {
                    if (s.parent === null) roots.add(id);
                    applied++;
                    continue;
                }
                const changed = this.editRecords(s, next, speaker);
                for (const r of changed) {
                    if (session !== null) Object.assign(r, { session, user });
                    else Object.assign(r, { user });
                }
                records.push(...changed);
                if (s.parent === null && changed.length) roots.add(id);
                if (s.parent === null && await this.regrouped(tree, now, next, (await this.speakerFor(now, treeSpeaker))?.id ?? null, speaker?.id ?? null)) {
                    records.push(...await this.rootPlacement(tree, id, next, speaker?.id ?? null, user, session, true));
                }
                applied++;
            }
            await placing.finish();
            const rootsEdited = [...roots].some(id => !placing.gone(id));
            if (records.length) await this.store.commit(records);
            const first_message_edit = rootsEdited ? { revision: this.revision() } : undefined;
            const sameTextSwipes = await Promise.all(went.map(async w => ({ node_id: w.node_id, same: await this.sameNamed(tree, w.same) })));
            return { ok: true, applied, rejected, sameTextSwipes, ...(first_message_edit ? { first_message_edit } : {}) };
        }));
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @param {bigint} id
     * @param {bigint} user
     * @param {bigint} session
     */
    async selectRecords(tree, parent, id, user, session) {
        const end = await this.store.chatQuery('branchEnd', { tree, at: id, session, user });
        return [this.moveTo(session, user, parent, id)[0], { kind: 'pointerMove', session, user, target: end }];
    }

    /**
     * Shows a card greeting as the session's opening: the stored opening holding it (with its line), else the greeting.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {GreetingRef} p.greeting
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: boolean, reason?: string }>}
     */
    useCardGreeting({ tree, greeting, actor }) {
        return this.serialized(tree, async () => {
            const openings = await this.openings(tree, { greeting });
            if (openings.greeting === null) return { ok: false, reason: 'no such greeting' };
            if (openings.greeting.standin !== null) {
                await this.goToNow({ tree, node_id: (await this.externalIds([openings.greeting.standin]))[0], actor });
            } else {
                await this.chooseCardGreetingNow({ tree, greeting, epoch: ChatEngine.epochOf(openings, greeting.card), actor });
            }
            return { ok: true };
        });
    }

    /**
     * Moves the tab to `node_id`, showing the most recently ended line below it: the tab's own, else the user's, else
     * anyone's (`branchEnd`). `node_id` null goes to the root with the default greeting and stores nothing.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.node_id
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: boolean, reason?: string }>}
     */
    goTo({ tree, node_id, actor }) {
        return this.serialized(tree, () => this.goToNow({ tree, node_id, actor }));
    }

    /**
     * `goTo` for callers already serialized on the tree.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.node_id
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: boolean, reason?: string }>}
     */
    async goToNow({ tree, node_id, actor }) {
        if (node_id === null) return this.chooseCardGreetingNow({ tree, greeting: null, epoch: 0, actor });
        const s = await this.messageOf(tree, node_id);
        if (!s) return { ok: false, reason: 'unknown node' };
        const records = [];
        const { user, session } = await this.actorIds(actor, records);
        if (session === null) throw new Error('goTo requires a session');
        const moves = await this.selectRecords(tree, s.parent, s.id, user, session);
        const [now] = await this.store.chatQuery('sessions', { ids: [session] });
        const shown = await this.store.chatQuery('followed', { tree, ...(s.parent === null ? {} : { at: s.parent }), session, user });
        if (now?.tree === tree && now.at === moves[1].target && shown === s.id) return { ok: true };
        records.push(...moves);
        await this.store.commit(records);
        return { ok: true };
    }

    /**
     * @param {object} p
     * @param {boolean} p.back
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, tree: bigint, at: string | null } | { ok: false, reason: string }>}
     */
    async step({ back, actor }) {
        const { session } = await this.knownActorIds(actor);
        const reached = session === null ? null : await this.store.chatQuery('historyStep', { session, back });
        if (reached === null) return { ok: false, reason: back ? 'nothing back' : 'nothing forward' };
        const tree = reached.target === null ? reached.tree : (await this.stored([reached.target])).get(reached.target).owner;
        return this.serialized(tree, async () => {
            const now = await this.store.chatQuery('historyStep', { session, back });
            if (now?.n !== reached.n) return { ok: false, reason: 'moved meanwhile' };
            const records = [];
            const { user } = await this.actorIds(actor, records);
            records.push({ kind: 'historyStep', session, user, n: reached.n, time: this.now() });
            await this.store.commit(records);
            return { ok: true, tree, at: reached.target === null ? null : (await this.externalIds([reached.target]))[0] };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {GreetingRef | null} p.greeting null for the tree's default
     * @param {number} [p.epoch] the card's default epoch
     * @param {Actor} p.actor
     */
    chooseCardGreeting({ tree, greeting, epoch = 0, actor }) {
        return this.serialized(tree, () => this.chooseCardGreetingNow({ tree, greeting, epoch, actor }));
    }

    /**
     * `chooseCardGreeting` for callers already serialized on the tree.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {GreetingRef | null} p.greeting
     * @param {number} p.epoch
     * @param {Actor} p.actor
     */
    async chooseCardGreetingNow({ tree, greeting, epoch, actor }) {
        const records = [];
        const { user, session } = await this.actorIds(actor, records);
        if (session === null) throw new Error('chooseCardGreeting requires a session');
        const choice = await this.choiceRecords(tree, greeting, epoch, user, session);
        if (!choice.length) return { ok: true };
        records.push(...choice);
        await this.store.commit(records);
        return { ok: true };
    }

    /**
     * @param {bigint} tree
     * @param {GreetingRef | null} greeting null for the tree's default
     * @param {number} epoch the card's default epoch
     * @param {bigint} user
     * @param {bigint} session
     * @returns {Promise<object[]>} empty if the session already shows that greeting
     */
    async choiceRecords(tree, greeting, epoch, user, session) {
        const [now] = await this.store.chatQuery('sessions', { ids: [session] });
        const atRoot = !!now && now.tree === tree && now.at === null;
        const chosen = now ? await this.cardChoice(tree, { session, user }) : null;
        if (atRoot && (chosen === null ? greeting === null : greeting !== null && chosen.card === greeting.card && chosen.id === greeting.id && chosen.epoch === epoch)) return [];
        const index = greetingChoice(greeting?.id ?? null, epoch);
        return [
            ...(atRoot ? [] : [{ kind: 'pointerRoot', session, user, tree, time: this.now() }]),
            greeting === null || greeting.card === tree
                ? { kind: 'greetingChoice', session, user, tree, index }
                : { kind: 'memberGreetingChoice', session, user, tree, card: greeting.card, index },
        ];
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} p.node_id
     * @param {Exclude<InsertPosition, { from: string }>} p.insertAt
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
     */
    placeMessage({ tree, node_id, insertAt, actor }) {
        return this.serialized(tree, async () => {
            const [id] = await this.messageIds([node_id]);
            const s = id === null ? undefined : (await this.stored([id])).get(id);
            if (!s || s.owner !== tree) return { ok: false, reason: 'unknown node' };
            if ('after' in insertAt) {
                const [a] = await this.messageIds([insertAt.after]);
                const sa = a === null ? undefined : (await this.stored([a])).get(a);
                if (!sa || sa.owner !== tree || sa.parent !== s.parent) return { ok: false, reason: 'not an alternative of it' };
            }
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            records.push({ kind: 'messagePlace', message: id, first: 'first' in insertAt, user, ...('after' in insertAt ? { after: (await this.messageIds([insertAt.after]))[0] } : {}), ...(session === null ? {} : { session }) });
            await this.store.commit(records);
            return { ok: true };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Speaker | null} p.treeSpeaker
     * @param {string} p.after
     * @param {string} p.before
     * @param {Record<string, any>} p.content
     * @param {string | null} [p.sendKey]
     * @param {Actor} p.actor
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     */
    graftMessage({ tree, treeSpeaker, after, before, content: given, sendKey = null, actor, writer = null }) {
        return this.serialized(tree, async () => {
            /** @type {object[]} */
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            if (sendKey) {
                const [stored] = await this.store.chatQuery('sent', { owner: tree, keys: [Buffer.from(sendKey, 'utf8')] });
                if (stored !== null) return { ok: true, node_id: (await this.externalIds([stored]))[0], already_stored: true };
            }
            const [a, b] = await this.messageIds([after, before]);
            const stored = await this.stored([a, b].filter(x => x !== null));
            const sa = a === null ? undefined : stored.get(a);
            const sb = b === null ? undefined : stored.get(b);
            if (!sa || sa.owner !== tree) return { ok: false, reason: 'unknown after node' };
            if (!sb || sb.owner !== tree) return { ok: false, reason: 'unknown before node' };
            if (sb.parent !== a) return { ok: false, reason: 'not adjacent' };
            const content = await authoredContent(null, given, writer);
            const [now] = session === null ? [null] : await this.store.chatQuery('sessions', { ids: [session] });
            const moves = session !== null && !(now?.tree === tree && now.at !== null && await this.store.chatQuery('within', { message: b, at: now.at }));
            const speaker = await this.speakerFor(content, treeSpeaker);
            const placing = new Placement(this, tree, { user, session }, records);
            placing.leaving(/** @type {bigint} */ (b));
            const time = this.now();
            const { id, made } = await placing.add(a, await this.identityOf(content, speaker?.id ?? null, []),
                () => this.newMessageRecords(records, tree, a, content, speaker, { time, session: moves ? session : null, user, sendKey: sendKey ? Buffer.from(sendKey, 'utf8') : null }));
            if (!made && moves) records.push(...this.moveTo(session, user, a, id));
            records.push({ kind: 'messagePlace', message: id, after: b, first: false, user, ...(session === null ? {} : { session }) });
            const under = await placing.move(/** @type {bigint} */ (b), id);
            if (moves) records.push(...this.moveTo(session, user, id, under));
            await placing.finish();
            await this.store.commit(records);
            return { ok: true, node_id: (await this.externalIds([id]))[0] };
        });
    }


    /**
     * @param {bigint} tree
     * @param {bigint} at
     * @param {bigint | null} session
     * @param {bigint} user
     * @returns {Promise<bigint | null>}
     */
    followedReply(tree, at, session, user) {
        return this.store.chatQuery('followed', { tree, at, ...(session === null ? {} : { session }), user });
    }

    /**
     * @param {bigint} tree
     * @param {bigint[]} roots
     * @param {bigint[]} keep
     * @param {boolean} [root]
     */
    async dropsOf(tree, roots, keep, root = false) {
        if (!roots.length && !root) return { bookmarks: [], changes: [] };
        const d = await this.store.chatQuery('subtreeDrops', { tree, roots, keep, root });
        const marks = d.bookmarks.length ? await this.store.chatQuery('bookmarks', { ids: d.bookmarks.map((/** @type {any} */ b) => b.id) }) : [];
        const onMessages = d.changes.filter((/** @type {any} */ c) => c.message !== null);
        const at = await this.externalIds([...d.bookmarks.map((/** @type {any} */ b) => b.at), ...onMessages.map((/** @type {any} */ c) => c.message)]);
        const changeAt = new Map(onMessages.map((/** @type {any} */ c, /** @type {number} */ i) => [c, at[d.bookmarks.length + i]]));
        return {
            bookmarks: d.bookmarks.map((/** @type {any} */ b, /** @type {number} */ i) => ({ id: String(b.id), name: marks[i]?.name ?? null, node_id: at[i] })),
            changes: d.changes.map((/** @type {any} */ c) => ({ id: String(c.id), key: c.key, node_id: changeAt.get(c) ?? null })),
        };
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {{ roots: bigint[], keep?: bigint[], records?: object[], root?: boolean, rootBookmarks?: { id: string, name: string | null }[], copies?: [bigint, bigint][] }} p.plan
     * @param {{ user: bigint, session: bigint | null }} p.who
     * @param {object[]} p.keys
     * @param {boolean} [p.preview]
     * @param {{ bookmarks?: string[], changes?: string[] }} [p.confirm]
     * @returns {Promise<EditOutcome>}
     */
    async applyEdit({ tree, plan, who, keys, preview, confirm }) {
        const drops = await this.dropsOf(tree, plan.roots, plan.keep ?? [], plan.root);
        for (const b of plan.rootBookmarks ?? []) drops.bookmarks.push({ ...b, node_id: null });
        if (preview) return { ok: true, preview: true, drops };
        const same = (/** @type {string[] | undefined} */ named, /** @type {{ id: string }[]} */ found) =>
            new Set(named ?? []).size === found.length && found.every(x => (named ?? []).includes(x.id));
        const any = confirm === 'any';
        if (!any && (drops.bookmarks.length || drops.changes.length) && !(same(confirm?.bookmarks, drops.bookmarks) && same(confirm?.changes, drops.changes))) {
            return { ok: false, reason: 'confirm', drops };
        }
        const actorPart = { user: who.user, ...(who.session === null ? {} : { session: who.session }) };
        const time = this.now();
        const records = [...keys, ...(plan.records ?? []), ...plan.roots.map(message => ({ kind: 'subtreeDelete', message, ...actorPart, time }))];
        if (plan.root && drops.changes.some(c => c.node_id === null)) records.push({ kind: 'rootStateClear', tree });
        if (records.length > keys.length) await this.store.commit(records);
        const copied = plan.copies?.length ? await this.copiedIds(plan.copies) : null;
        return { ok: true, ...(any ? { drops } : {}), ...(copied ? { copied } : {}) };
    }

    /**
     * @param {[bigint, bigint][]} copies
     * @returns {Promise<Record<string, string>>}
     */
    async copiedIds(copies) {
        const outside = await this.externalIds(copies.flat());
        return Object.fromEntries(copies.map((_, i) => [outside[2 * i], outside[2 * i + 1]]));
    }

    /**
     * @param {bigint} tree
     * @param {string} nodeId
     */
    async messageOf(tree, nodeId) {
        const [id] = await this.messageIds([nodeId]);
        const s = id === null ? undefined : (await this.stored([id])).get(id);
        return s && s.owner === tree ? s : null;
    }

    /**
     * @param {bigint} tree
     * @param {string} nodeId
     * @returns {Promise<Record<string, any> | null>}
     */
    async displayedMessage(tree, nodeId) {
        const s = await this.messageOf(tree, nodeId);
        if (!s) return null;
        const [message] = await this.decoded([s], { shown: true });
        if (isItemized(s)) message.extra = { ...(message.extra && typeof message.extra === 'object' ? message.extra : {}), [ITEMIZED_PROMPT_FLAG]: true };
        return message;
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} session
     * @returns {Promise<bigint[] | null>}
     */
    async currentPath(tree, session) {
        if (session === null) return null;
        const [now] = await this.store.chatQuery('sessions', { ids: [session] });
        if (!now || now.tree !== tree) return null;
        return now.at === null ? [] : this.store.chatQuery('path', { tree, at: now.at });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Actor} p.actor
     * @param {boolean} [p.preview]
     * @param {{ bookmarks?: string[], changes?: string[] } | 'any'} [p.confirm]
     * @param {(who: { user: bigint, session: bigint | null }) => Promise<{ roots: bigint[], keep?: bigint[], records?: object[], root?: boolean } | { ok: false, reason: string }>} plan
     * @returns {Promise<EditOutcome>}
     */
    edit({ tree, actor, preview, confirm }, plan) {
        return this.serialized(tree, async () => {
            const keys = [];
            const who = await this.actorIds(actor, keys);
            const planned = await plan(who);
            if ('ok' in planned) return planned;
            return this.applyEdit({ tree, plan: planned, who, keys, preview, confirm });
        });
    }

    /**
     * @param {EditRequest & { node_id: string }} p
     */
    deleteSubtree(p) {
        return this.edit(p, async () => {
            const s = await this.messageOf(p.tree, p.node_id);
            return s ? { roots: [s.id] } : { ok: false, reason: 'unknown node' };
        });
    }

    /**
     * @param {EditRequest & { node_id: string }} p
     */
    deleteSwipes(p) {
        return this.edit(p, async () => {
            const s = await this.messageOf(p.tree, p.node_id);
            return s ? { roots: await this.children(p.tree, s.parent) } : { ok: false, reason: 'unknown node' };
        });
    }

    /**
     * @param {{ tree: bigint, actor: Actor }} p
     */
    deleteTree({ tree, actor }) {
        return this.edit({ tree, actor, confirm: 'any' }, async () => {
            /** @type {object[]} */
            const records = [];
            /** @type {{ id: string, name: string | null }[]} */
            const rootBookmarks = [];
            let after;
            for (;;) {
                const page = await this.bookmarks({ tree, after, limit: 500 });
                for (const b of page.rows) {
                    if (b.at !== null) continue;
                    records.push({ kind: 'positionDelete', id: BigInt(b.id) });
                    rootBookmarks.push({ id: String(b.id), name: b.name ?? null });
                }
                if (!page.more) break;
                after = page.rows[page.rows.length - 1].id;
            }
            records.push(...(await bookmarkNameStyleDeletes(this.store, rootBookmarks.map(b => b.id))));
            return { roots: await this.children(tree, null), records, root: true, rootBookmarks };
        });
    }

    /**
     * @param {EditRequest & { node_id: string }} p
     */
    deleteBelow(p) {
        return this.edit(p, async () => {
            const s = await this.messageOf(p.tree, p.node_id);
            return s ? { roots: await this.children(p.tree, s.id) } : { ok: false, reason: 'unknown node' };
        });
    }

    /**
     * @param {EditRequest & { node_id: string }} p
     */
    deletePath(p) {
        return this.edit(p, async ({ session }) => {
            const s = await this.messageOf(p.tree, p.node_id);
            if (!s) return { ok: false, reason: 'unknown node' };
            const path = await this.currentPath(p.tree, session);
            const from = path ? path.indexOf(s.id) : -1;
            if (!path || from < 0) return { ok: false, reason: 'not on the path' };
            const stored = await this.stored(path);
            const replies = (/** @type {number} */ i) => stored.get(path[i]).replies;
            let t = path.length - 1;
            if (replies(t) > 0) return { roots: [] };
            while (t - 1 >= from && replies(t - 1) === 1) t--;
            return { roots: [path[t]] };
        });
    }

    /**
     * @param {EditRequest & { first: string, last: string }} p
     */
    cutFromPath(p) {
        return this.edit(p, async ({ user, session }) => {
            const range = await this.cutRange(p, session);
            if ('ok' in range) return range;
            const { path, fi, li } = range;
            const end = path.length - 1;
            const stored = await this.stored(path);
            const replies = (/** @type {number} */ i) => stored.get(path[i]).replies;
            let k = end + 1;
            if (li < end && replies(end) === 0) {
                k = end;
                while (k - 1 > li && replies(k - 1) === 1) k--;
            }
            const before = fi > 0 ? path[fi - 1] : null;
            const moved = k === li + 1 && k <= end;
            /** @type {bigint[]} */
            const roots = [];
            if (replies(li) - (moved ? 1 : 0) <= 0) {
                let t = li;
                while (t - 1 >= fi && replies(t - 1) === 1) t--;
                roots.push(path[t]);
            }
            /** @type {object[]} */
            const records = [];
            const placing = new Placement(this, p.tree, { user, session }, records);
            placing.deleting(roots);
            /** @type {[bigint, bigint][]} */
            const copies = [];
            /** @type {bigint | null} */
            let parent = before;
            /** @type {bigint | null} */
            let first = null;
            for (let i = li + 1; i < k; i++) {
                const [key] = await placing.storedKeys([path[i]]);
                const under = parent;
                const { id } = await placing.add(under, key, async () => {
                    const id = this.next.message++;
                    records.push(...await this.copyRecords(stored.get(path[i]), id, under, user));
                    this.keyNew(records, id);
                    return id;
                });
                copies.push([path[i], id]);
                first ??= id;
                parent = id;
            }
            if (k <= end) {
                const at = await placing.move(path[k], parent);
                if (at === path[k] && parent === before) records.push({ kind: 'messagePlace', message: path[k], after: path[fi], first: false, user, ...(session === null ? {} : { session }) });
                first ??= at;
            }
            if (first !== null) records.push(this.moveTo(/** @type {bigint} */ (session), user, before, first)[0]);
            const newEnd = k <= end ? placing.survivor(path[end]) : parent;
            if (newEnd !== path[end]) {
                records.push(newEnd === null ? { kind: 'pointerRoot', session, user, tree: p.tree, time: this.now() } : { kind: 'pointerMove', session, user, target: newEnd });
            }
            await placing.finish();
            return { roots, keep: [...(moved ? [path[k]] : []), ...placing.merged()], records, copies };
        });
    }

    /**
     * @param {EditRequest & { first: string, last: string }} p
     */
    cutEverywhere(p) {
        return this.edit(p, async ({ user, session }) => {
            const range = await this.cutRange(p, session);
            if ('ok' in range) return range;
            const { path, fi, li } = range;
            const before = fi > 0 ? path[fi - 1] : null;
            const actorPart = { user, ...(session === null ? {} : { session }) };
            /** @type {object[]} */
            const records = [];
            const placing = new Placement(this, p.tree, { user, session }, records);
            placing.deleting([path[fi]]);
            const keep = [];
            let anchor = path[fi];
            for (let i = fi; i <= li; i++) {
                for (const c of await this.children(p.tree, path[i])) {
                    if (i < li && c === path[i + 1]) continue;
                    if (await placing.move(c, before) !== c) continue;
                    if (before !== null) {
                        records.push({ kind: 'messagePlace', message: c, after: anchor, first: false, ...actorPart });
                        anchor = c;
                    }
                    keep.push(c);
                }
            }
            if (li < path.length - 1) records.push(this.moveTo(/** @type {bigint} */ (session), user, before, path[li + 1])[0]);
            await placing.finish();
            return { roots: [path[fi]], keep: [...keep, ...placing.merged()], records };
        });
    }

    /**
     * @param {EditRequest & { first: string, last: string }} p
     * @param {bigint | null} session
     * @returns {Promise<{ path: bigint[], fi: number, li: number } | { ok: false, reason: string }>}
     */
    async cutRange(p, session) {
        if (session === null) throw new Error('cutRange requires a session');
        const [a, b] = await Promise.all([this.messageOf(p.tree, p.first), this.messageOf(p.tree, p.last)]);
        if (!a || !b) return { ok: false, reason: 'unknown node' };
        const path = await this.currentPath(p.tree, session);
        const fi = path ? path.indexOf(a.id) : -1;
        const li = path ? path.indexOf(b.id) : -1;
        if (!path || fi < 0 || li < fi) return { ok: false, reason: 'not on the path' };
        return { path, fi, li };
    }

    /**
     * @param {any} s
     * @param {bigint} id
     * @param {bigint | null} parent
     * @param {bigint} user
     */
    async copyRecords(s, id, parent, user) {
        const inAppend = ((s.flags >>> 8) & 3) === 0;
        /** @type {Record<string, unknown>} */
        const append = { kind: 'messageAppend', id, owner: s.owner, time: s.time, flags: s.flags, user, text: '' };
        if (parent !== null) append.parent = parent;
        if (s.speaker !== null) append.speaker = s.speaker;
        if (s.name !== null) append.name = s.name;
        const records = [append];
        for (const t of s.texts) {
            if (inAppend && t.field === TOP.mes) append.text = t.text;
            else records.push({ kind: 'textValue', message: id, field: t.field, text: t.text });
        }
        for (const v of s.values) records.push({ kind: 'jsonValue', message: id, field: v.field, json: v.json });
        for (const t of s.times) records.push({ kind: 'messageTime', message: id, field: t.field, delta: t.delta });
        if (s.itemized) {
            const it = await this.store.chatQuery('itemization', { message: s.id });
            if (it) records.push({ kind: 'itemization', message: id, raw: it.raw, data: it.data });
        }
        for (const c of await this.store.chatQuery('activeChanges', { message: s.id })) {
            /** @type {Record<string, unknown>} */
            const r = { kind: 'stateChange', id: this.next.change++, message: id, time: c.time, author: c.author, key: c.key, user };
            if (c.ref !== null) r.ref = c.ref;
            if (c.confidence !== null) r.confidence = c.confidence;
            if (c.value !== null) r.value = c.value;
            records.push(r);
        }
        return records;
    }


    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.node_id
     * @param {string | null} p.name
     * @param {string} [p.numbered] with a null `name`: names it the first free "<numbered> N"
     * @param {boolean} [p.suggested]
     * @param {number} [p.mode]
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, bookmark: bigint, name: string } | { ok: false, reason: 'unknown node' | 'name taken' }>}
     */
    createBookmark({ tree, node_id, name, numbered, suggested = false, mode = MODE.following, actor }) {
        return this.serialized(tree, async () => {
            const s = node_id === null ? null : await this.messageOf(tree, node_id);
            if (node_id !== null && !s) return { ok: false, reason: 'unknown node' };
            const records = [];
            const actorIds = await this.actorIds(actor, records);
            if (actorIds.session === null) throw new Error('createBookmark requires a session');
            let label = name ?? chatNameAt(await this.owner(tree), this.now());
            if (name === null && numbered !== undefined) label = await numberedName(numbered, n => this.nameTaken(tree, n));
            else if (suggested || name === null) label = await freeName(label, n => this.nameTaken(tree, n));
            else if (await this.nameTaken(tree, label)) return { ok: false, reason: 'name taken' };
            const b = this.next.position++;
            const where = s === null ? { kind: 'positionRoot', tree, time: this.now() } : { kind: 'positionCreate', pointer: s.id };
            records.push({ id: b, mode, session: actorIds.session, user: actorIds.user, ...where });
            records.push({ kind: 'positionName', id: b, name: label });
            await this.store.commit(records);
            return { ok: true, bookmark: b, name: label };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {Speaker | null} p.treeSpeaker
     * @param {string | null} p.name
     * @param {Record<string, any>[]} p.messages
     * @param {Record<string, unknown>} [p.metadata] upstream `chat_metadata`; `variables` is dropped, a locked
     *   background becomes the chat's background statement
     * @param {Actor} p.actor
     * @param {boolean} [p.bookmark]
     * @returns {Promise<{ ok: true, bookmark: bigint | null, name: string | null, node_ids: string[] } | { ok: false, reason: string }>}
     */
    async importChat({ tree, treeSpeaker, name, messages, metadata, actor, bookmark = true }) {
        [name, messages, metadata] = wellFormed([name, messages, metadata]);
        const asStart = await this.startWriter(tree);
        const pathNodeIds = await this.serialized(tree, async () => {
            /** @type {object[]} */
            const records = [];
            const { user } = await this.actorIds({ user: actor.user }, records);
            const placing = new Placement(this, tree, { user, session: null }, records);
            const now = this.now();
            /** @type {bigint[]} */
            const chosen = [];
            /** @type {bigint | null} */
            let parent = null;
            let written = 0;
            for (const msg of messages) {
                const { contents: given, selected } = swipesOf(msg);
                const contents = [];
                for (const content of given) contents.push(await authoredContent(null, parent === null ? asStart(content, (await this.speakerFor(content, treeSpeaker))?.id ?? null) : content, null));
                /** @type {bigint | null} */
                let pick = null;
                for (const [k, content] of contents.entries()) {
                    const speaker = await this.speakerFor(content, treeSpeaker);
                    const under = parent;
                    const { id: sid } = await placing.add(under, await this.identityOf(content, speaker?.id ?? null, []), () => {
                        const time = now + written++;
                        return this.newMessageRecords(records, tree, under, content, speaker, { time, session: null, user, sendKey: null });
                    });
                    if (k === selected) pick = sid;
                }
                parent = /** @type {bigint} */ (pick);
                chosen.push(parent);
            }
            await placing.finish();
            if (records.length) await this.store.commit(records);
            return this.externalIds(chosen);
        });
        const last = pathNodeIds.length ? pathNodeIds[pathNodeIds.length - 1] : null;
        const { metadata: kept, statements } = fromUpstreamMetadata({ ...(metadata && typeof metadata === 'object' ? metadata : {}) });
        delete kept.variables;
        if (statements.length) {
            const [message] = last === null ? [null] : await this.messageIds([last]);
            kept[message === null || message === undefined ? CHAT_STATEMENTS : chatStatementsAt(message)] = statements;
        }
        if (Object.keys(kept).length > 0) {
            await this.mergeMetadata({ tree, at: last, set: kept, unset: [], actor });
        }
        if (!bookmark) return { ok: true, bookmark: null, name: null, node_ids: pathNodeIds };
        const made = await this.createBookmark({ tree, node_id: last, name, suggested: true, actor });
        if (!made.ok) return made;
        return { ok: true, bookmark: made.bookmark, name: made.name, node_ids: pathNodeIds };
    }

    /**
     * @param {Record<string, any>} record
     * @returns {Promise<{ tree: bigint | null, at: string | null } | null>}
     */
    async stateChangeTarget(record) {
        if (record.kind !== 'stateChange' && record.kind !== 'stateUnset') return { tree: null, at: null };
        if (record.message === undefined) return { tree: record.tree, at: null };
        const s = (await this.stored([record.message])).get(record.message);
        return s ? { tree: s.owner, at: this.externalId(s) } : null;
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {string | null} [p.session]
     * @param {number} [p.ifHash]
     * @returns {Promise<{ state: Record<string, unknown>, hash: number } | { unchanged: true } | null>}
     */
    async stateAt({ tree, at, session = null, ifHash }) {
        let message = null;
        if (at !== null) {
            [message] = await this.messageIds([at]);
            const s = message === null ? undefined : (await this.stored([message])).get(message);
            if (!s || s.owner !== tree) return null;
        }
        const state = await this.metadata(tree, message, session);
        const hash = jsonHash(state);
        return ifHash === hash ? { unchanged: true } : { state, hash };
    }

    /**
     * Removes message `at`'s own statements for `keys`, so inherited values apply again.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} p.at message node id
     * @param {string[]} p.keys
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true } | { ok: false, reason: 'unknown message' }>}
     */
    revertStatements({ tree, at, keys, actor }) {
        return this.serialized(tree, async () => {
            const [message] = await this.messageIds([at]);
            if (message === null) return { ok: false, reason: 'unknown message' };
            const taken = (await this.store.chatQuery('activeChanges', { message })).filter((/** @type {{ key: unknown }} */ c) => typeof c.key === 'string' && keys.includes(c.key));
            if (taken.length === 0) return { ok: true };
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            const time = this.now();
            for (const c of taken) records.push({ kind: 'stateRevert', id: this.next.change++, reverts: c.id, time, author: AUTHOR.user, user, ...(session === null ? {} : { session }) });
            await this.store.commit(records);
            return { ok: true };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {Record<string, unknown>} p.set
     * @param {string[]} p.unset
     * @param {Actor} p.actor
     * @param {number} [p.author]
     * @param {(state: Record<string, unknown>) => { set?: Record<string, unknown>, unset?: string[] }} [p.edit] extra
     *   changes computed from the metadata at `at` at write time
     */
    mergeMetadata({ tree, at, set, unset, actor, author = AUTHOR.user, edit }) {
        return this.serialized(tree, async () => {
            let message = null;
            if (at !== null) {
                [message] = await this.messageIds([at]);
                if (message === null) return { ok: false, reason: 'unknown chat' };
            }
            const state = await this.resolvedState(await this.store.chatQuery('state', { tree, ...(message === null ? {} : { at: message }) }));
            const now = new Map(state.map(e => [e.field, e.json]));
            if (edit) {
                const edited = edit(Object.fromEntries([...now].map(([key, json]) => [key, JSON.parse(json)])));
                set = { ...set, ...edited.set };
                unset = [...(Array.isArray(unset) ? unset : []), ...(edited.unset ?? [])];
            }
            /** @type {Map<string, string | undefined>} */
            const touched = new Map();
            for (const [key, value] of Object.entries(set ?? {})) {
                if (value === undefined || DERIVED_METADATA.has(key)) continue;
                touched.set(key, JSON.stringify(value));
            }
            for (const key of Array.isArray(unset) ? unset : []) {
                if (typeof key !== 'string' || DERIVED_METADATA.has(key)) continue;
                touched.set(key, undefined);
            }
            const changes = [...touched].filter(([key, value]) => now.get(key) !== value);
            if (changes.length === 0) return { ok: true };
            const lorebooks = changes.filter(([key]) => key === WORLD_INFO).map(([, value]) => (value === undefined ? undefined : JSON.parse(value)));
            await this.withWorldLinks(lorebooks, async link => {
                const records = [];
                const { user, session } = await this.actorIds(actor, records);
                const where = message === null ? { tree } : { message };
                const time = this.now();
                for (const [key, value] of changes) {
                    /** @type {Record<string, unknown>} */
                    const r = { kind: 'stateChange', id: this.next.change++, ...where, time, author, key, user };
                    if (session !== null) r.session = session;
                    if (value !== undefined) r.value = key === WORLD_INFO ? await link(value, records) : value;
                    records.push(r);
                }
                await this.store.commit(records);
            });
            return { ok: true };
        });
    }

    /**
     * @param {{ field: string, json: string }[]} state
     */
    async resolvedState(state) {
        const isLink = (/** @type {{ field: string, json: string }} */ e) => e.field === WORLD_INFO && e.json.startsWith(LINK);
        const links = state.filter(isLink);
        const resolved = links.length && this.people.books ? await this.people.books.resolved(links.map(e => BigInt(e.json.slice(1).split(' ')[0]))) : [];
        let i = 0;
        return state.map(e => {
            if (!isLink(e)) return e;
            const [id, ...own] = e.json.slice(1).split(' ');
            const name = own.length ? JSON.parse(own.join(' ')) : resolved[i]?.key ?? id;
            i++;
            return { ...e, json: JSON.stringify(name) };
        });
    }

    /**
     * @template T
     * @param {unknown[]} values
     * @param {(link: (json: string, records: object[]) => Promise<string>) => Promise<T>} fn
     * @returns {Promise<T>}
     */
    withWorldLinks(values, fn) {
        const books = this.people.books;
        const keys = books ? values.filter(v => typeof v === 'string').map(v => bookKey(/** @type {string} */ (v))).filter(Boolean) : [];
        /** @type {Map<string, bigint>} */
        const made = new Map();
        const link = async (/** @type {string} */ json, /** @type {object[]} */ records) => {
            const value = JSON.parse(json);
            const key = books && typeof value === 'string' ? bookKey(value) : '';
            if (!key || !books) return json;
            let id = made.get(key) ?? await books.find(key);
            if (id === null) {
                id = books.newId();
                records.push({ kind: 'entityCreate', entity: id, type: 3, key, added: Date.now() });
            }
            made.set(key, id);
            return value === key ? `${LINK}${id}` : `${LINK}${id} ${json}`;
        };
        return keys.length && books ? books.lane(keys, () => fn(link)) : fn(link);
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} at
     * @param {string | null} [session]
     */
    async metadata(tree, at, session = null) {
        const state = await this.resolvedState(await this.store.chatQuery('state', { tree, ...(at === null ? {} : { at }) }));
        /** @type {Record<string, unknown>} */
        const out = {};
        for (const e of state) {
            if (e.field.startsWith(STATEMENT_PREFIX) || e.field.startsWith(CHAT_SETTING) || e.field.startsWith(CHAT_BUNDLE)) continue;
            out[e.field] = JSON.parse(e.json);
        }
        if (session !== null) out.integrity = session;
        return out;
    }

    /**
     * @param {bigint} tree
     * @param {unknown} keys
     * @returns {Promise<string[]>}
     */
    async storedSendKeys(tree, keys) {
        const storedKeysAsked = Array.isArray(keys) ? keys.filter(k => typeof k === 'string' && k !== '').slice(0, 100) : [];
        if (!storedKeysAsked.length) return [];
        const found = await this.store.chatQuery('sent', { owner: tree, keys: storedKeysAsked.map(k => Buffer.from(k, 'utf8')) });
        return storedKeysAsked.filter((_, i) => found[i] !== null);
    }


    /**
     * @param {object} p
     * @param {string} p.node_id
     * @param {Record<string, unknown>} p.entry
     * @returns {Promise<'written' | 'unchanged' | 'no-message'>}
     */
    async recordItemization({ node_id, entry }) {
        const [id] = await this.messageIds([node_id]);
        const s = id === null ? undefined : (await this.stored([id])).get(id);
        if (!s) return 'no-message';
        const stored = { ...entry };
        delete stored.mesId;
        const data = await zstdCompress(Buffer.from(JSON.stringify(stored)));
        return this.serialized(s.owner, async () => {
            const now = await this.store.chatQuery('itemization', { message: id });
            if (now && Buffer.compare(Buffer.from(now.data), data) === 0) return 'unchanged';
            if (!(await this.stored([s.id])).has(s.id)) return 'no-message';
            await this.store.commit([{ kind: 'itemization', message: id, raw: Boolean(stored.rawPrompt), data }]);
            return 'written';
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {Record<string, unknown>[]} p.entries
     * @returns {Promise<{ stored: number, unchanged: number, unmatched: { entry: number, mesId: unknown, why: string }[] } | null>}
     */
    importItemizations({ tree, at, entries }) {
        return this.serialized(tree, async () => {
            const ids = await this.pathIds(tree, at);
            if (!ids) return null;
            const stored = await this.stored(ids);
            const result = { stored: 0, unchanged: 0, unmatched: /** @type {{ entry: number, mesId: unknown, why: string }[]} */ ([]) };
            const records = [];
            const seen = new Set();
            for (const [i, entry] of entries.entries()) {
                const mesId = entry?.mesId;
                const index = Number(mesId);
                const leave = (/** @type {string} */ why) => result.unmatched.push({ entry: i, mesId: mesId ?? null, why });
                if (!Number.isInteger(index) || index < 0) { leave('no message position (mesId)'); continue; }
                if (seen.has(index)) { leave('a later entry for a message that had one (upstream showed the first)'); continue; }
                seen.add(index);
                const s = index < ids.length ? stored.get(ids[index]) : undefined;
                if (!s) { leave(`past the chat's end (${ids.length} messages)`); continue; }
                const kept = { ...entry };
                delete kept.mesId;
                const data = await zstdCompress(Buffer.from(JSON.stringify(kept)));
                if (s.itemized) {
                    const now = await this.store.chatQuery('itemization', { message: s.id });
                    if (now && Buffer.compare(Buffer.from(now.data), data) === 0) result.unchanged++;
                    else leave('the message has another itemization already');
                    continue;
                }
                records.push({ kind: 'itemization', message: s.id, raw: Boolean(kept.rawPrompt), data });
                result.stored++;
            }
            if (records.length) await this.store.commit(records);
            return result;
        });
    }

    /**
     * @param {object} p
     * @param {string} p.node_id
     * @returns {Promise<{ entry: Record<string, unknown>, previous_node_id: string | null } | null>}
     */
    async readItemization({ node_id }) {
        const [id] = await this.messageIds([node_id]);
        const s = id === null ? undefined : (await this.stored([id])).get(id);
        if (!s) return null;
        const found = await this.store.chatQuery('itemization', { message: id });
        if (!found) return null;
        const above = (await this.store.chatQuery('path', { tree: s.owner, at: id })).slice(0, -1).reverse();
        const stored = await this.stored(above);
        const previous = above.find(m => stored.has(m) && isItemized(stored.get(m)) && stored.get(m).itemized.raw === true);
        return {
            entry: JSON.parse((await zstdDecompress(found.data)).toString('utf8')),
            previous_node_id: previous === undefined ? null : this.externalId(stored.get(previous)),
        };
    }

    /**
     * @param {{ batch?: number, pause?: number }} [p]
     * @returns {Promise<number>}
     */
    async clearItemizations({ batch = 256, pause = 10 } = {}) {
        let removed = 0;
        for (;;) {
            const page = await this.store.chatQuery('itemized', { limit: batch });
            if (!page.ids.length) return removed;
            await this.store.commit(page.ids.map(message => ({ kind: 'itemization', message, raw: false })));
            removed += page.ids.length;
            if (!page.more) return removed;
            await new Promise(resolve => setTimeout(resolve, pause));
        }
    }

    /**
     * @param {bigint} tree
     * @param {string | null} at
     * @returns {Promise<bigint[] | null>}
     */
    async pathIds(tree, at) {
        if (at === null) return [];
        const [id] = await this.messageIds([at]);
        const s = id === null ? undefined : (await this.stored([id])).get(id);
        if (!s || s.owner !== tree) return null;
        return this.store.chatQuery('path', { tree, at: id });
    }


    /**
     * @param {{ sid: bigint, position: bigint, tree: bigint | null, at: bigint | null }[]} entries
     * @param {boolean} withMetadata
     */
    async sessionRows(entries, withMetadata) {
        const sessions = entries.length ? await this.store.chatQuery('sessions', { ids: entries.map(e => e.sid) }) : [];
        const ats = entries.map(e => e.at).filter(a => a !== null);
        const stored = await this.stored(/** @type {bigint[]} */ (ats));
        const ids = [...stored.keys()];
        const decoded = new Map((await this.decoded(ids.map(id => stored.get(id)), { shown: true })).map((d, i) => [ids[i], d]));
        const rows = [];
        for (const [i, e] of entries.entries()) {
            const s = sessions[i];
            if (!s || e.tree === null) continue;
            const m = e.at === null ? undefined : stored.get(e.at);
            const count = await this.store.chatQuery('messageCount', { tree: e.tree, ...(e.at === null ? {} : { at: e.at }) });
            /** @type {Record<string, any>} */
            const row = {
                session: s.key,
                name: s.name,
                position: e.position,
                tree: e.tree,
                at: m ? this.externalId(m) : null,
                message_count: count.count,
                count_estimate: count.estimate,
                last_mes: m ? textInList(decoded.get(e.at)) : null,
                last_activity: m && !m.damaged ? m.time : null,
            };
            if (withMetadata) row.chat_metadata = await this.metadata(e.tree, e.at, s.key);
            rows.push(row);
        }
        return rows;
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {bigint} [p.before]
     * @param {number} p.limit
     * @param {boolean} [p.withMetadata]
     */
    async sessionsInTree({ tree, before, limit, withMetadata = false }) {
        const page = await this.store.chatQuery('inTree', { tree, limit: limit + 1, ...(before === undefined ? {} : { before }) });
        const entries = [];
        for (const { position, session } of page.slice(0, limit)) {
            const where = await this.store.chatQuery('sessionInTree', { session, tree });
            entries.push({ sid: session, position, tree, at: where?.at ?? null });
        }
        return { rows: await this.sessionRows(entries, withMetadata), more: page.length > limit };
    }

    /**
     * @param {string | undefined} session
     */
    async sessionId(session) {
        if (session === undefined) return null;
        const [sid] = await this.store.chatQuery('ids', { space: SPACE.session, keys: [session] });
        return sid;
    }

    /**
     * Rows of a tree's chat list (`listed` in engine/src/store/recent_history.rs): its tips, plus bookmarks at messages
     * no tip shows.
     * @param {bigint} tree
     * @param {{ kind: 'at' | 'group' | 'bookmark', message: bigint | null, split: bigint | null, leaves: number, bookmark: bigint | null, key: [bigint, bigint, bigint] }[]} items
     * @param {boolean} withMetadata
     * @returns {Promise<ListRow[]>}
     */
    async listRows(tree, items, withMetadata) {
        const bookmarks = [...new Set(items.flatMap(i => (i.bookmark === null ? [] : [i.bookmark])))];
        const marks = new Map((bookmarks.length ? await this.store.chatQuery('bookmarks', { ids: bookmarks }) : []).filter(Boolean).map(b => [b.id, b]));
        const ats = items.flatMap(i => [i.message, i.split]).filter(a => a !== null);
        const stored = await this.stored(/** @type {bigint[]} */ (ats));
        const ids = [...stored.keys()];
        const decoded = new Map((await this.decoded(ids.map(id => stored.get(id)), { shown: true })).map((d, i) => [ids[i], d]));
        const rows = [];
        for (const item of items) {
            const m = item.message === null ? undefined : stored.get(item.message);
            if (item.message !== null && !m) continue;
            const count = await this.store.chatQuery('messageCount', { tree, ...(item.message === null ? {} : { at: item.message }) });
            let split = null;
            if (item.kind === 'group') {
                const at = item.split === null ? undefined : stored.get(item.split);
                const number = item.split === null ? null : (await this.store.chatQuery('messageCount', { tree, at: item.split })).count - 1;
                split = { node_id: at ? this.externalId(at) : null, number };
            }
            /** @type {ListRow} */
            const row = {
                kind: item.kind,
                tree,
                at: m ? this.externalId(m) : null,
                bookmark: item.bookmark === null ? null : String(item.bookmark),
                name: item.bookmark === null ? null : marks.get(item.bookmark)?.name ?? null,
                split,
                others: item.kind === 'group' ? Math.max(0, item.leaves - 1) : 0,
                group: item.kind === 'group' ? JSON.stringify({ tree: String(tree), split: item.split === null ? null : String(item.split) }) : null,
                position: listCursor(item.key),
                message_count: count.count,
                count_estimate: count.estimate,
                last_mes: m ? textInList(decoded.get(/** @type {bigint} */ (item.message))) : null,
                last_activity: m && !m.damaged ? m.time : null,
            };
            if (withMetadata) row.chat_metadata = await this.metadata(tree, item.message, null);
            rows.push(row);
        }
        return rows;
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} [p.after]
     * @param {number} p.limit
     * @param {boolean} [p.withMetadata]
     */
    async chatList({ tree, after, limit, withMetadata = false }) {
        return this.searchChatList({ tree, search: '', after, limit, withMetadata });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} p.search
     * @param {string} [p.after] `position` of the row to continue after
     * @param {number} p.limit
     * @param {boolean} [p.withMetadata]
     * @param {string} [p.scanCursor]
     * @param {number} [p.scanBytes]
     * @param {boolean} [p.bookmarksOnly]
     */
    async searchChatList({ tree, search, after, limit, withMetadata = false, scanCursor, scanBytes, bookmarksOnly = false }) {
        const from = after === undefined ? undefined : LIST_CURSOR.exec(after);
        if (from === null) throw new Error('invalid cursor');
        if (scanCursor !== undefined && !/^m\d+$/.test(scanCursor)) throw new Error('invalid scan cursor');
        const page = await this.store.chatSearchList({
            tree, clauses: searchClauses(search), limit, bookmarksOnly,
            ...(from === undefined ? {} : { after: [BigInt(from[1]), BigInt(from[2]), BigInt(from[3])] }),
            ...(search.trim() ? { scan: true } : {}),
            ...(scanCursor === undefined ? {} : { scanBelow: BigInt(scanCursor.slice(1)) }),
            ...(scanBytes === undefined ? {} : { scanBytes }),
        });
        return {
            rows: await this.listRows(tree, [...page.hits, ...page.scanned], withMetadata),
            more: page.more,
            exact: page.exact && page.scan === undefined,
            ...(page.next === undefined ? {} : { next: listCursor(page.next) }),
            ...(page.scan === undefined ? {} : { scanCursor: `m${page.scan}` }),
        };
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<(bigint | null)[]>}
     */
    async bookmarkAt(ids) {
        const out = [];
        for (const message of ids) out.push((await this.store.chatQuery('bookmarksAt', { message }))[0] ?? null);
        return out;
    }

    /**
     * Deletes the part of the line unique to tip `node_id`: from just below its split point down to the tip.
     * @param {EditRequest & { node_id: string }} p
     */
    deleteLine(p) {
        return this.edit(p, async () => {
            const s = await this.messageOf(p.tree, p.node_id);
            return s ? { roots: [await this.store.chatQuery('lineStart', { at: s.id })] } : { ok: false, reason: 'unknown node' };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} [p.before]
     * @param {number} p.limit
     * @param {boolean} [p.withMetadata]
     */
    async recentSessions({ before, limit, withMetadata = false }) {
        const page = await this.store.chatQuery('recent', { limit: limit + 1, ...(before === undefined ? {} : { before }) });
        const pageEntries = page.slice(0, limit);
        const sessions = pageEntries.length ? await this.store.chatQuery('sessions', { ids: pageEntries.map(e => e.session) }) : [];
        const entries = pageEntries.map((e, i) => ({ sid: e.session, position: e.position, tree: sessions[i]?.tree ?? null, at: sessions[i]?.at ?? null }));
        return { rows: await this.sessionRows(entries, withMetadata), more: page.length > limit };
    }

    /**
     * A page of recent history (engine/src/store/recent_history.rs), latest activity first. Entries are messages tabs
     * are at (`at`) or groups of leaves split off at one message (`group`), shown as the latest leaf.
     * @param {object} p
     * @param {bigint | null} p.tree null for all trees
     * @param {string | null} [p.before] previous page's `next`
     * @param {number} p.limit
     * @returns {Promise<{ entries: HistoryEntry[], next: string | null }>}
     */
    async recentHistory({ tree, before = null, limit }) {
        const page = await this.store.chatQuery('recentHistory', { ...(tree === null ? {} : { tree }), limit: limit + 1, ...(before === null ? {} : { before: Buffer.from(before, 'base64url') }) });
        const pageEntries = page.slice(0, limit);
        return { entries: await this.historyEntries(pageEntries), next: page.length > limit ? pageEntries[pageEntries.length - 1].cursor.toString('base64url') : null };
    }

    /**
     * A page of a `recentHistory` group's leaves, latest first, including the shown one.
     * @param {object} p
     * @param {string} p.group
     * @param {string | null} [p.before] previous page's `next`
     * @param {number} p.limit
     * @returns {Promise<{ leaves: HistoryMessage[], next: string | null }>}
     */
    async historyLeaves({ group, before = null, limit }) {
        const { tree, split } = JSON.parse(group);
        const page = await this.store.chatQuery('historyLeaves', { tree: BigInt(tree), ...(split === null ? {} : { split: BigInt(split) }), limit: limit + 1, ...(before === null ? {} : { before: Buffer.from(before, 'base64url') }) });
        /** @type {{ cursor: Buffer, message: bigint }[]} */
        const pageLeaves = page.slice(0, limit);
        const messages = await this.historyMessages(pageLeaves.map(t => t.message));
        const leaves = /** @type {HistoryMessage[]} */ (pageLeaves.map(t => messages.get(t.message)).filter(m => m !== undefined));
        return { leaves, next: page.length > limit ? pageLeaves[pageLeaves.length - 1].cursor.toString('base64url') : null };
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<Map<bigint, HistoryMessage>>}
     */
    async historyMessages(ids) {
        const stored = await this.stored(ids);
        const found = [...stored.keys()];
        const decoded = await this.decoded(found.map(id => stored.get(id)), { shown: true });
        return new Map(found.map((id, i) => {
            const m = decoded[i];
            return [id, {
                node_id: this.externalId(stored.get(id)),
                mes: m?.damaged ? DAMAGED_MESSAGE : typeof m?.mes === 'string' ? m.mes : '',
                name: typeof m?.name === 'string' ? m.name : '',
                is_user: m?.is_user === true,
                is_system: m?.is_system === true,
                send_date: m?.send_date ?? null,
            }];
        }));
    }

    /**
     * @param {any[]} rows engine `recentHistory` rows
     * @returns {Promise<HistoryEntry[]>}
     */
    async historyEntries(rows) {
        const messages = await this.historyMessages(rows.flatMap(r => (r.split === null ? [r.message] : [r.message, r.split])));
        const out = [];
        for (const r of rows) {
            const message = messages.get(r.message);
            if (!message) continue;
            let split = null;
            if (r.kind === 'group') {
                const at = r.split === null ? null : messages.get(r.split);
                if (r.split !== null && !at) continue;
                const number = r.split === null ? null : (await this.store.chatQuery('messageCount', { tree: r.tree, at: r.split })).count - 1;
                split = { node_id: at ? at.node_id : null, number };
            }
            out.push({
                kind: r.kind,
                tree: r.tree,
                message,
                split,
                leaves: r.leaves,
                group: r.kind === 'group' ? JSON.stringify({ tree: String(r.tree), split: r.split === null ? null : String(r.split) }) : null,
            });
        }
        return out;
    }

    /**
     * @param {object} p
     * @param {string} p.session
     * @param {string | null} p.name
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, name: string | null }>}
     */
    nameSession({ session, name, actor }) {
        return this.serialized(`session:${session}`, async () => {
            const records = [];
            const { session: sid } = await this.actorIds({ ...actor, session }, records);
            const [now] = await this.store.chatQuery('sessions', { ids: [sid] });
            if ((now?.name ?? null) === name) return { ok: true, name };
            records.push({ kind: 'positionName', id: sid, ...(name === null ? {} : { name }) });
            await this.store.commit(records);
            return { ok: true, name };
        });
    }

    /**
     * @param {string} session
     */
    deleteSession(session) {
        return this.serialized(`session:${session}`, async () => {
            const [sid] = await this.store.chatQuery('ids', { space: SPACE.session, keys: [session] });
            if (sid === null) return { ok: false, reason: 'unknown session' };
            await this.store.commit([{ kind: 'positionDelete', id: sid }]);
            return { ok: true };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} [p.after]
     * @param {number} p.limit
     */
    async bookmarks({ tree, after, limit }) {
        const page = await this.store.chatQuery('treeBookmarks', { tree, limit: limit + 1, ...(after === undefined ? {} : { after: BigInt(after) }) });
        const pageBookmarks = page.slice(0, limit);
        const external = await this.externalIds(pageBookmarks.flatMap(b => [b.at, b.createdAt]).filter(id => id !== null));
        let e = 0;
        const next = (/** @type {bigint | null} */ id) => (id === null ? null : external[e++]);
        const rows = pageBookmarks.map(b => ({
            id: String(b.id),
            name: b.name,
            mode: b.mode === MODE.pinned ? 'pinned' : 'following',
            at: next(b.at),
            created_at: next(b.createdAt),
        }));
        return { rows, more: page.length > limit };
    }

    /**
     * @param {bigint} tree
     * @param {string} bookmark
     */
    async bookmarkOf(tree, bookmark) {
        if (!DECIMAL.test(bookmark)) return null;
        const [b] = await this.store.chatQuery('bookmarks', { ids: [BigInt(bookmark)] });
        if (!b) return null;
        if (b.at === null) return b.root === tree ? b : null;
        const s = (await this.stored([b.at])).get(b.at);
        return s && s.owner === tree ? b : null;
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} p.bookmark
     * @param {{ name?: string | null, mode?: number, delete?: true }} p.change
     */
    changeBookmark({ tree, bookmark, change }) {
        return this.serialized(tree, async () => {
            const b = await this.bookmarkOf(tree, bookmark);
            if (!b) return { ok: false, reason: 'unknown bookmark' };
            const records = [];
            let name = b.name;
            if (change.delete) records.push({ kind: 'positionDelete', id: b.id }, ...(await bookmarkNameStyleDeletes(this.store, [b.id])));
            else {
                if (change.name !== undefined && change.name !== b.name) {
                    if (change.name === null || change.name.trim() === '') return { ok: false, reason: 'a chat needs a name' };
                    if (await this.nameTaken(tree, change.name, b.id)) return { ok: false, reason: 'name taken' };
                    name = change.name;
                    records.push({ kind: 'positionName', id: b.id, ...(name === null ? {} : { name }) });
                }
                if (change.mode !== undefined && change.mode !== b.mode) records.push({ kind: 'positionMode', id: b.id, mode: change.mode });
            }
            if (records.length) await this.store.commit(records);
            return change.delete ? { ok: true } : { ok: true, name };
        });
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string} p.bookmark
     * @param {string | null} p.node_id
     * @returns {Promise<{ ok: true, moved: boolean } | { ok: false, reason: 'unknown bookmark' | 'unknown message' }>}
     */
    moveBookmark({ tree, bookmark, node_id }) {
        return this.serialized(tree, async () => {
            const b = await this.bookmarkOf(tree, bookmark);
            if (!b) return { ok: false, reason: 'unknown bookmark' };
            let at = null;
            if (node_id !== null) {
                [at] = await this.messageIds([node_id]);
                if (at === null) return { ok: false, reason: 'unknown message' };
            }
            if (at === b.at) return { ok: true, moved: false };
            await this.store.commit([{ kind: 'positionMove', id: b.id, time: this.now(), ...(at === null ? {} : { at }) }]);
            return { ok: true, moved: true };
        });
    }


    /**
     * Index and sibling count of each message; for openings, unstored card greetings count as siblings
     * (`firstMessageSwipes` order).
     * @param {bigint} tree
     * @param {bigint[]} ids
     * @param {Map<bigint, any>} [given] stored rows, if already read
     * @returns {Promise<{ index: number, count: number }[]>}
     */
    async siblingPlaces(tree, ids, given) {
        if (!ids.length) return [];
        const stored = given ?? await this.stored(ids);
        const roots = ids.filter(id => stored.get(id).parent === null);
        const replies = ids.filter(id => stored.get(id).parent !== null);
        const ranks = replies.length ? await this.store.chatQuery('ranks', { ids: replies }) : [];
        const openings = roots.length ? await this.openings(tree, { ids: roots }) : null;
        return ids.map(id => {
            if (stored.get(id).parent === null) return { index: /** @type {Openings} */ (openings).places[roots.indexOf(id)] ?? 0, count: /** @type {Openings} */ (openings).total };
            const { rank, total } = ranks[replies.indexOf(id)];
            return { index: Number(rank) - 1, count: Number(total) };
        });
    }

    /**
     * Sibling at `index` under `parent`, or among the openings when `parent` is null (unstored card greetings count).
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.parent
     * @param {number} p.index
     * @returns {Promise<{ id: bigint } | { greeting: GreetingRef, epoch: number } | null>}
     */
    async siblingAt({ tree, parent, index }) {
        if (!Number.isInteger(index) || index < 0) return null;
        if (parent !== null) {
            const s = await this.messageOf(tree, parent);
            if (!s) return null;
            const page = await this.store.chatQuery('children', { tree, parent: s.id, from: index + 1, limit: 1 });
            return page.ids.length ? { id: page.ids[0] } : null;
        }
        const openings = await this.openings(tree, { from: index, limit: 1 });
        const [there] = openings.entries;
        if (there === undefined) return null;
        if ('node' in there) return { id: there.node };
        const greeting = { card: there.greeting.card, id: there.greeting.id };
        return { greeting, epoch: ChatEngine.epochOf(openings, greeting.card) };
    }

    /**
     * Index among the openings of an unstored card greeting, with its card's default epoch.
     * @param {bigint} tree
     * @param {GreetingRef} greeting
     * @returns {Promise<{ index: number, count: number, epoch: number } | null>} null if the tree doesn't offer it or a
     *   stored opening holds it
     */
    async greetingPlace(tree, greeting) {
        const openings = await this.openings(tree, { greeting });
        if (openings.greeting === null || openings.greeting.standin !== null) return null;
        return { index: openings.greeting.index, count: openings.total, epoch: ChatEngine.epochOf(openings, greeting.card) };
    }

    /**
     * Position among siblings, in `siblingAt` indexes.
     * @param {bigint} tree
     * @param {{ node_id: string } | { greeting: GreetingRef }} of stored message or unstored card greeting
     * @returns {Promise<{ parent: string | null, index: number, count: number } | null>} null if not in the tree
     */
    async placeOf(tree, of) {
        if ('node_id' in of) {
            const s = await this.messageOf(tree, of.node_id);
            if (!s) return null;
            const [place] = await this.siblingPlaces(tree, [s.id]);
            return { parent: s.parent === null ? null : (await this.externalIds([s.parent]))[0], ...place };
        }
        const place = await this.greetingPlace(tree, of.greeting);
        return place === null ? null : { parent: null, index: place.index, count: place.count };
    }

    /**
     * Neighbor siblings of each message (`besideIndex`), each with the line `goTo` would show: the sibling and the most
     * recently ended line below it.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {({ node_id: string } | { greeting: GreetingRef })[]} p.of see `placeOf`
     * @param {Actor} p.actor
     * @returns {Promise<({ before: Record<string, any>[] | null, after: Record<string, any>[] | null } | null)[]>} null
     *   for messages not in the tree; an unstored card greeting appears as the opening the session would show, with
     *   `greeting`
     */
    async nearSiblings({ tree, of, actor }) {
        const { user, session } = await this.knownActorIds(actor);
        const near = [];
        for (const one of of) {
            const place = await this.placeOf(tree, one);
            if (place === null) {
                near.push(null);
                continue;
            }
            /** @param {number | null} index */
            const lineAt = async (index) => {
                if (index === null) return null;
                const there = await this.siblingAt({ tree, parent: place.parent, index });
                if (there === null) return null;
                if ('greeting' in there) {
                    const { entries } = await this.openings(tree, { from: index, limit: 1 });
                    const [swipe] = await this.openingSwipes(tree, entries);
                    return swipe ? [{ ...swipe, sibling_index: index, sibling_count: place.count }] : null;
                }
                const end = await this.store.chatQuery('branchEnd', { tree, at: there.id, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
                const path = /** @type {bigint[]} */ (await this.store.chatQuery('path', { tree, at: end }));
                return (await this.sent(tree, path.slice(path.indexOf(there.id)))).messages;
            };
            near.push({ before: await lineAt(besideIndex(place, 'before')), after: await lineAt(besideIndex(place, 'after')) });
        }
        return near;
    }

    /**
     * Moves the tab to the sibling at `index` (`siblingAt`): `goTo` for a stored message, a greeting choice for an
     * unstored card greeting.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.parent
     * @param {number} p.index
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, node_id: string | null } | { ok: false, reason: string }>} node_id null for a card greeting
     */
    goToSibling({ tree, parent, index, actor }) {
        return this.serialized(tree, async () => {
            const there = await this.siblingAt({ tree, parent, index });
            return there === null ? { ok: false, reason: 'unknown node' } : this.goThere(tree, there, actor);
        });
    }

    /**
     * Moves the tab to the sibling on `side` (`besideIndex`), like `goToSibling`.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {{ node_id: string } | { greeting: GreetingRef }} p.of starting message, see `placeOf`
     * @param {'before' | 'after'} p.side
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, node_id: string | null } | { ok: false, reason: 'unknown node' | 'no sibling' }>}
     *   node_id null for a card greeting
     */
    goBeside({ tree, of, side, actor }) {
        return this.serialized(tree, async () => {
            const place = await this.placeOf(tree, of);
            if (place === null) return { ok: false, reason: 'unknown node' };
            const index = besideIndex(place, side);
            const there = index === null ? null : await this.siblingAt({ tree, parent: place.parent, index });
            return there === null ? { ok: false, reason: 'no sibling' } : this.goThere(tree, there, actor);
        });
    }

    /**
     * Moves the tab to `to`; an unstored card greeting becomes the tab's greeting choice.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {{ node_id: string } | { greeting: GreetingRef }} p.to see `placeOf`
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, node_id: string | null } | { ok: false, reason: 'unknown node' }>}
     */
    goToMessage({ tree, to, actor }) {
        return this.serialized(tree, async () => {
            if ('node_id' in to) {
                const went = await this.goToNow({ tree, node_id: to.node_id, actor });
                return went.ok ? { ok: true, node_id: to.node_id } : { ok: false, reason: 'unknown node' };
            }
            const place = await this.greetingPlace(tree, to.greeting);
            if (place === null) return { ok: false, reason: 'unknown node' };
            return this.goThere(tree, { greeting: to.greeting, epoch: place.epoch }, actor);
        });
    }

    /**
     * `goToSibling`'s move for callers already serialized on the tree.
     * @param {bigint} tree
     * @param {{ id: bigint } | { greeting: GreetingRef, epoch: number }} there
     * @param {Actor} actor
     * @returns {Promise<{ ok: true, node_id: string | null }>}
     */
    async goThere(tree, there, actor) {
        if ('greeting' in there) {
            await this.chooseCardGreetingNow({ tree, greeting: there.greeting, epoch: there.epoch, actor });
            return { ok: true, node_id: null };
        }
        const [nodeId] = await this.externalIds([there.id]);
        await this.goToNow({ tree, node_id: nodeId, actor });
        return { ok: true, node_id: nodeId };
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {string | null} [p.session]
     * @param {'none' | 'last' | 'all'} [p.damaged] which messages may be damaged (`damaged: true`, without content); any
     *   other throws a `DamagedRefusal`
     */
    async load({ tree, at, session = null, damaged = 'none' }) {
        let atId = null;
        if (at !== null) {
            [atId] = await this.messageIds([at]);
            if (atId === null) return null;
        }
        const ids = atId === null ? [] : await this.store.chatQuery('path', { tree, at: atId });
        const { messages, all } = await this.sent(tree, ids, { damaged });
        return { messages, metadata: await this.metadata(tree, atId, session), node_id: atId === null ? null : this.externalId(/** @type {any} */ (all.get(atId))) };
    }

    /**
     * The messages of the line that ends at `at`, last first, read a few at a time. A damaged one is given as
     * `damagedMessage`.
     * @param {{ tree: bigint, at: string }} p
     * @returns {AsyncGenerator<Record<string, any>, void, void>}
     */
    async* lineUp({ tree, at }) {
        const [atId] = await this.messageIds([at]);
        if (atId === null) return;
        const ids = /** @type {bigint[]} */ (await this.store.chatQuery('path', { tree, at: atId }));
        for (let end = ids.length, size = 4; end > 0; end -= size, size = Math.min(size * 2, 64)) {
            const read = ids.slice(Math.max(0, end - size), end);
            const all = await this.stored(read);
            const piece = read.map(id => all.get(id));
            const messages = await this.decoded(piece, { shown: true });
            for (let i = piece.length - 1; i >= 0; i--) yield { ...messages[i], node_id: this.externalId(piece[i]) };
        }
    }

    /**
     * Page form of a line's messages: id, sibling position, bookmarks at each, and the itemized-prompt flag.
     * @param {bigint} tree
     * @param {bigint[]} ids
     * @param {{ damaged?: 'none' | 'last' | 'all' }} [o] as for `load`
     */
    async sent(tree, ids, { damaged = 'all' } = {}) {
        const all = await this.stored(ids);
        const read = damaged === 'last' && all.get(ids[ids.length - 1])?.damaged ? ids.slice(0, -1) : ids;
        const refused = damaged === 'all' ? -1 : read.findIndex(id => all.get(id).damaged);
        if (refused >= 0) throw new DamagedRefusal(`Message #${refused} in this chat`);
        const decodedList = await this.decoded(read.map(id => all.get(id)), { shown: damaged === 'all' });
        if (read !== ids) decodedList.push(damagedMessage());
        const decoded = new Map(ids.map((id, i) => [id, decodedList[i]]));
        const bookmarkIds = [...new Set(ids.flatMap(id => (all.get(id).damaged ? [] : all.get(id).branches)))];
        const bookmarks = bookmarkIds.length ? await this.store.chatQuery('bookmarks', { ids: bookmarkIds }) : [];
        const labels = new Map(bookmarkIds.map((b, i) => [b, bookmarks[i]?.name]).filter(([, name]) => name));
        const places = await this.siblingPlaces(tree, ids, all);
        const messages = [];
        for (const [i, id] of ids.entries()) {
            const s = all.get(id);
            const msg = { ...decoded.get(id) };
            msg.node_id = this.externalId(s);
            msg.sibling_index = places[i].index;
            msg.sibling_count = places[i].count;
            if (s.damaged) {
                messages.push(msg);
                continue;
            }
            const made = s.branches.filter(b => labels.has(b)).map(b => labels.get(b));
            if (made.length) {
                if (!msg.extra || typeof msg.extra !== 'object') msg.extra = {};
                msg.extra.bookmark_link = made[made.length - 1];
                msg.extra.branches = made;
            }
            if (s.itemized) msg.extra = { ...(msg.extra && typeof msg.extra === 'object' ? msg.extra : {}), [ITEMIZED_PROMPT_FLAG]: true };
            messages.push(msg);
        }
        return { messages, all };
    }
}

const LIST_CURSOR = /^(\d+):(\d+):(\d+)$/;

/**
 * @param {[bigint, bigint, bigint]} key
 */
function listCursor(key) {
    return key.join(':');
}
