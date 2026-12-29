import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import { textEdit } from './text-edit.js';
import { sentAt } from './timestamps.js';
import { baseOf, draftAfterSend, mergeDraft } from './draft-merge.js';
import { META, TOP, appendSpeaker, decodeMessage, encodeMessage, messageRecords, speakerIdOf, withoutSpeakerFlags } from './chat-codec.js';
import { linkedLorebook, startOf } from './held.js';
import { TYPE } from './library-codes.js';
import { ITEMIZED_PROMPT_FLAG } from './prompt-itemization.js';
import { deleteSettings, withSettings, withSettingsApart } from './prompt-settings.js';
import { jsonHash } from './hash-utils.js';
import { searchClauses } from './search-clauses.js';
import { SPACE, actorIds, idOf } from './actor-ids.js';
import { hashGreetingText } from './greeting-ops.js';
import { bookmarkNameStyleDeletes } from './bookmark-name-styles.js';
import { authoredContent } from './message-authorship.js';
import { countCommits } from './store-revision.js';
import { changing } from '../engine/changes.js';
import { wellFormed } from './well-formed.js';
import { DAMAGED_MESSAGE, DamagedRefusal, damagedId, idOfDamaged } from './damaged.js';

export { SPACE };

const zstdCompress = promisify(zlib.zstdCompress);
const zstdDecompress = promisify(zlib.zstdDecompress);

/** The lane of what itemizations share, taken inside a tree's. */
const ITEMIZATIONS = 'itemizations';

/** @param {Record<string, unknown>} entry */
const packed = entry => zstdCompress(Buffer.from(JSON.stringify(entry)));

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

export const AUTHOR = Object.freeze({ user: 0, script: 1, model: 2, rule: 3, migration: 4 });
const PRODUCED = 16;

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
 * A change of what a point holds: the key's value from there on, or without `value` that it is unset. A value is stored as
 * JSON, except a lorebook link (`lorebookValue`). `again`: written even if the point holds it already, which makes it the
 * latest.
 * @typedef {{ key: string, value?: unknown, again?: boolean }} StateOp
 * @typedef {{ key: string, json: string | null }} ProducedChange
 *
 * Changes to what a point holds, from what it holds when they are written, as stored.
 * @typedef {(held: Map<string, string>) => StateOp[] | Promise<StateOp[]>} ChangeHeld
 */

/**
 * @param {unknown} value
 * @returns {string} as stored
 */
const heldText = value => (typeof value === 'string' && linkedLorebook(value) !== null ? value : JSON.stringify(value));

/**
 * @param {string} text as stored
 * @returns {unknown}
 */
export const heldValue = text => (linkedLorebook(text) !== null ? text : JSON.parse(text));

/**
 * @param {StateOp[] | null | undefined} ops
 * @param {Map<string, string>} state
 * @returns {ProducedChange[]}
 */
export function producedChanges(ops, state) {
    /** @type {ProducedChange[]} */
    const out = [];
    for (const op of Array.isArray(ops) ? ops : []) {
        if (typeof op?.key !== 'string') continue;
        const json = op.value === undefined ? undefined : heldText(op.value);
        if (state.get(op.key) === json && !op.again) continue;
        if (json === undefined) state.delete(op.key);
        else state.set(op.key, json);
        out.push({ key: op.key, json: json ?? null });
    }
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
 * Identity input for the store (`identity::Probe` in engine/src/store/identity.rs): written `content` and the `produced`
 * changes applied after those of stored message `changesOf`, if given. Messages with equal identity are the same message.
 * @param {Record<string, any>} content
 * @param {{ key: string, json: string | null }[]} produced
 * @param {bigint} [changesOf]
 */
function contentProbe(content, produced, changesOf) {
    const enc = encodeMessage(content, 0, null);
    return {
        flags: enc.flags,
        text: enc.text,
        speaker: enc.speaker,
        ...(enc.name === null ? {} : { name: enc.name }),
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
 * A card greeting offered as a history's first message, by someone present at its start.
 * @typedef {{ card: bigint, id: number, text: string }} TreeGreeting
 */

/**
 * @param {Record<string, any>} content first message
 * @returns {bigint | null} the character whose greeting it can be
 */
function greeterOf(content) {
    const speaker = speakerIdOf(content);
    return typeof speaker === 'bigint' && content.is_user !== true ? speaker : null;
}

/** Lane of `ChatEngine.start`; the others are ids of histories. Taken before those. */
export const STARTS = 'starts';

const GROUP_SPAN = 2n ** 32n;

/**
 * Opening group of a card greeting. Group 0 holds openings from no greeting. Both ids must be below 2^32.
 * @param {bigint} card
 * @param {number} id
 * @returns {bigint}
 */
export function greetingGroup(card, id) {
    if (!Number.isInteger(id) || id < 0 || BigInt(id) + 1n >= GROUP_SPAN || card < 0n || card >= GROUP_SPAN) {
        throw new RangeError(`greeting ${id} of character ${card} has no opening group`);
    }
    return card * GROUP_SPAN + BigInt(id) + 1n;
}

/**
 * @param {Record<string, any>} content first message
 * @returns {bigint} group of the greeting it came from; 0n for none
 */
function openingGroup(content) {
    const card = greeterOf(content);
    const id = content.extra?.greeting_id;
    return card === null || !Number.isInteger(id) ? 0n : greetingGroup(card, id);
}

/**
 * A first message whose text equals a greeting of its speaker is linked to it (greeting id + text hash); any other keeps
 * its origin greeting, unlinked. With `extra.greeting_edited` it goes on standing in that greeting's place.
 * @param {Record<string, any>} content
 * @param {TreeGreeting[]} greetings
 * @returns {Record<string, any>}
 */
export function linkedToCard(content, greetings) {
    const card = greeterOf(content);
    const same = typeof content?.mes === 'string' ? greetings.find(g => g.card === card && g.text === content.mes) : undefined;
    const extra = { ...(content?.extra && typeof content.extra === 'object' ? content.extra : {}) };
    if (same) {
        extra.greeting_id = same.id;
        extra.greeting_hash = hashGreetingText(same.text);
        delete extra.greeting_edited;
    } else {
        delete extra.greeting_hash;
        if (!Number.isInteger(extra.greeting_id)) delete extra.greeting_id;
    }
    return { ...content, extra };
}

/**
 * How an edit of a first message is written. One that was a greeting of its card stays in that greeting's place.
 * @param {Record<string, any>} now
 * @param {Record<string, any>} edited
 * @param {TreeGreeting[]} greetings
 * @returns {Record<string, any>}
 */
function editedStart(now, edited, greetings) {
    const next = linkedToCard(edited, greetings);
    const card = greeterOf(now);
    const wasGreeting = greetings.some(g => g.card === card && g.id === now.extra?.greeting_id && g.text === now.mes);
    if (next.extra.greeting_hash === undefined && wasGreeting && openingGroup(next) === openingGroup(now)) next.extra.greeting_edited = true;
    return next;
}

/**
 * A first message as one that doesn't stand in its greeting's place (`editedStart`).
 * @param {Record<string, any>} content
 * @returns {Record<string, any>}
 */
function besideGreeting(content) {
    if (content.extra?.greeting_edited === undefined) return content;
    const extra = { ...content.extra };
    delete extra.greeting_edited;
    return { ...content, extra };
}

/**
 * @param {{ field: number | string, json: string }[]} values a stored message's
 * @param {Record<string, any>} content the message, with some of `extra` left out
 * @returns {{ field: number | string, json: string }[]} those of `content`
 */
function extraValues(values, content) {
    const left = encodeMessage(content, 0, null).values;
    const order = left.get(META.extraOrder);
    const kept = values.filter(({ field }) => field !== META.extraOrder && (typeof field !== 'string' || left.has(field)));
    return order === undefined ? kept : [...kept, { field: META.extraOrder, json: order }];
}

/** Page form of a message that can't be read. */
const damagedMessage = () => ({ damaged: true, speaker: 'unknown', name: '', is_user: false, is_system: false, mes: '', extra: {} });

/** @param {any} stored */
const isItemized = stored => !stored.damaged && !!stored.itemized;

/**
 * @param {string|null} nodeId
 * @param {Record<string, any>} o
 * @param {boolean} itemized
 */
function swipeEntry(nodeId, o, itemized) {
    /** @type {Record<string, any> & { node_id: string|null, mes: string, extra: Record<string, any> }} */
    const entry = { ...(o?.damaged ? { damaged: true } : {}), node_id: nodeId, mes: o?.mes ?? '', send_date: o?.send_date, extra: o?.extra ?? {}, name: o?.name, is_user: !!o?.is_user, speaker: o?.speaker, ...(typeof o?.persona === 'string' ? { persona: o.persona } : {}) };
    if (itemized) entry.extra = { ...(entry.extra && typeof entry.extra === 'object' ? entry.extra : {}), [ITEMIZED_PROMPT_FLAG]: true };
    return entry;
}

/**
 * @typedef {import('./chat-codec.js').Speaker} Speaker
 * @typedef {object} People
 * @property {(ids: bigint[], o?: { shown?: boolean }) => Promise<Map<bigint, Speaker>>} speakers a damaged one throws, or is
 *   left out with `shown`
 * @property {(card: bigint) => Promise<{ greetings: { id: number, text: string }[], defaultId: number | null, defaultEpoch: number } | null>} greetingModel
 * @property {(cards: bigint[]) => Promise<Map<bigint, Map<number, number>>>} greetingTimes card -> greeting id ->
 *   text write time (ms), where known; doesn't read whole cards
 * @property {(tree: bigint) => Promise<bigint[]>} greeters the library's characters present at a history's start, whose
 *   greetings can open it, in order
 * @property {() => bigint} newId for a new history
 */

/**
 * @typedef {object} Start
 * @property {{ character: bigint, muted?: boolean }[]} people in order
 * @property {Record<string, unknown>} [set] what the start holds besides them
 * @property {Actor} actor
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
 * A state in a list: an end, or a bookmarked one.
 * @typedef {object} ListRow
 * @property {bigint} tree
 * @property {HistoryMessage | null} message null: the start
 * @property {number} others how many other ends are behind this one, as they split off at the same state
 * @property {{ node_id: string | null, number: number | null } | null} split that state, with its message number from 0;
 *   both null: the start. Null without `others`
 * @property {string} group for `endGroup`
 * @property {{ id: string, name: string }[]} bookmarks at it
 * @property {string} position cursor for the rows after this one
 * @property {number} message_count
 * @property {boolean} count_estimate
 * @property {number | null} time
 * @property {boolean} played in a character's list: whether they are there only as played by the user
 */

/**
 * A history, those of its lines that begin with a message, or what a character is or was in; nothing: every history.
 * @typedef {{} | { tree: bigint, through?: bigint } | { character: bigint }} EndsOf
 */

/**
 * @typedef {{ tree: bigint, message: bigint | null, split: bigint | null, count: number, time: number | null, played: boolean, cursor: bigint[], bookmarks: bigint[] }} EngineRow
 */

/**
 * @typedef {object} EditRequest
 * @property {bigint} tree
 * @property {Actor} actor
 */

/**
 * What an item in the recycle bin is known by: what was deleted.
 * @typedef {{ entity: string } | { message: string }} BinThing
 */

/**
 * `item`: what went to the recycle bin; null when nothing did. `copied`: node ids of messages that had to be copied, to
 * those of their copies. `put`: node ids of what was put in the line. `undo`: what `undoCut` takes, unless a cut only put
 * something in the recycle bin.
 * @typedef {{ ok: true, item: BinThing | null, copied?: Record<string, string>, put?: string[], undo?: CutUndo }
 *   | { ok: false, reason: string }} EditOutcome
 */

/**
 * As `EditOutcome`, in the store's ids. `roots`: first messages of the lines that go to the recycle bin, as one item.
 * `moved`, `made`: as in `CutUndo`; `made` has all of the copies.
 * @typedef {{ roots: bigint[], records?: object[], copies?: [bigint, bigint][], put?: bigint[], moved?: { message: bigint, under: bigint, after: bigint | null }[], made?: bigint[] }} EditPlan
 */

/**
 * `moved`: the messages that took the place of what was cut, each with the one it was under and the one it came after
 * there, null if it was the first. `made`: the first and last of the copies that were not there before; each is under the
 * one before it.
 * @typedef {{ moved: { message: string, under: string, after: string | null }[], made: { first: string, last: string } | null }} CutUndo
 */

/**
 * Greetings offered as a history's first message (`cardGreetings`): those of everyone present at its start, in order.
 * Parallel arrays: greeting k is `greetings[k]` (page form) of `cards[k]`, id `ids[k]`, default epoch `epochs[k]`.
 * `defaultAt` is the index of the first card-with-greetings' default; null if it has none.
 * @typedef {{ greetings: Record<string, any>[], ids: number[], cards: bigint[], epochs: number[], defaultAt: number | null }} CardGreetings
 */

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
 * What a draft follows: a stored message, a history's start, or a greeting there (`greetingGroup`).
 * @typedef {{ message: bigint } | { tree: bigint, group?: bigint }} DraftOwner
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
     * @param {{ user: bigint | undefined, session: bigint | null }} who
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
        /** @type {Map<bigint, bigint[]>} `ChatEngine.binnedLines` of the messages read so far, with this commit's merges */
        this.binned = new Map();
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
     * Merges `from` into `to`: same identity, same parent. Lines in the recycle bin that were below `from` come back below
     * `to`; the store refuses to delete `from` while there are any.
     * @param {bigint} from
     * @param {bigint} to
     */
    async merge(from, to) {
        const under = [...await this.kids(from)];
        this.into.set(from, to);
        for (const c of under) await this.move(c, to);
        const binned = await this.binnedBelow(from);
        this.binned.set(to, [...await this.binnedBelow(to), ...binned]);
        this.binned.set(from, []);
        for (const line of binned) this.records.push({ kind: 'messageParent', message: line, parent: to, ...this.actorPart });
        const time = this.engine.now();
        for (const b of /** @type {bigint[]} */ (await this.engine.store.chatQuery('bookmarksAt', { message: from }))) {
            this.records.push({ kind: 'positionMove', id: b, time, at: to });
        }
    }

    /**
     * @param {bigint} id
     * @returns {Promise<bigint[]>} first messages of lines that were deleted from right below `id` and are in the recycle bin,
     *   at this point in the commit
     */
    async binnedBelow(id) {
        let lines = this.binned.get(id);
        if (!lines) this.binned.set(id, lines = this.written.has(id) ? [] : await this.engine.binnedLines(id));
        return lines;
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
     * A tab stays in a history that goes to the recycle bin, so that it is there again once that is restored. Until then it
     * is nowhere.
     * @param {string} session
     */
    async pointer(session) {
        const [sid] = await this.store.chatQuery('ids', { space: SPACE.session, keys: [session] });
        if (sid === null) return null;
        const [s] = await this.store.chatQuery('sessions', { ids: [sid] });
        if (!s || s.tree === null || s.binned) return null;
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
        for (const s of stored) if (typeof s.speaker === 'bigint') speakerIds.add(s.speaker);
        const speakers = speakerIds.size ? await this.people.speakers([...speakerIds], { shown }) : new Map();
        return stored.map(s => JSON.parse(decodeMessage(s, id => speakers.get(id) ?? null)));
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
     * @param {bigint} message
     * @returns {Promise<bigint[]>} first messages of the lines in the recycle bin that were deleted from right below it
     */
    binnedLines(message) {
        return this.store.chatQuery('binnedBelow', { message });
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
     * @returns {Promise<Speaker | null>} null where no character speaks
     */
    async speakerOf(content) {
        const id = speakerIdOf(content);
        return typeof id === 'bigint' ? (await this.people.speakers([id])).get(id) ?? null : null;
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
     * @returns {Promise<(content: Record<string, any>) => Record<string, any>>} maps a first message to its written form
     */
    async startWriter(tree) {
        const greetings = ChatEngine.treeGreetings(await this.cardGreetings(tree));
        return content => linkedToCard(content, greetings);
    }

    /**
     * Re-applies `linkedToCard` to a history's stored first messages, with `greetings` as those of `card`.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {{ id: number, text: string }[]} p.greetings
     * @param {bigint} p.card character whose greetings changed
     * @param {Actor} p.actor
     * @param {(message: Record<string, any>) => boolean} [p.only] filter; default all
     * @returns {Promise<number>} number changed
     */
    async relinkStarts({ tree, greetings, actor, only = () => true, card }) {
        const own = [
            ...ChatEngine.treeGreetings(await this.cardGreetings(tree)).filter(g => g.card !== card),
            ...greetings.map(g => ({ card, id: g.id, text: g.text })),
        ];
        const edits = [];
        for (const { message, stored } of await this.firstMessages(tree)) {
            if (stored.damaged || !only(message)) continue;
            const extra = linkedToCard(message, own).extra;
            if (JSON.stringify(extra) !== JSON.stringify(message?.extra ?? {})) edits.push({ node_id: this.externalId(stored), patch: { extra } });
        }
        if (!edits.length) return 0;
        const done = await this.editMessages({ tree, edits, actor, asStart: content => linkedToCard(content, own) });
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
                if (!(await this.people.greeters(tree)).includes(card)) return;
                const ranks = await this.store.chatQuery('ranks', { ids });
                const stored = await this.stored(ids);
                const decoded = await this.decoded(ids.map(id => stored.get(id)));
                const records = [];
                const { user } = await this.actorIds(actor, records);
                const speakers = await this.people.speakers([card]);
                const group = greetingGroup(card, greeting.id);
                const groupState = await this.store.chatQuery('rootGroup', { tree, group });
                let held = groupState.last !== null && ids.includes(groupState.last);
                for (let i = 0; i < ids.length; i++) {
                    const before = stored.get(ids[i]);
                    const message = decoded[i];
                    if (!before || before.parent !== null || greeterOf(message) !== card || message.mes !== greeting.text) continue;
                    const sameOrigin = message.extra?.greeting_id === greeting.id;
                    if (sameOrigin && held) continue;
                    const next = sameOrigin ? message : linkedToCard(message, [{ card, ...greeting }]);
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
        const cards = await this.people.greeters(tree);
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
        const greetingOf = (/** @type {OpeningGreeting} */ g) => ({ id: g.id, hash: hashGreetingText(g.text), speaker: String(g.card) });
        const times = cards.length ? await this.people.greetingTimes(cards) : new Map();
        const writtenOf = (/** @type {OpeningGreeting} */ g) => times.get(g.card)?.get(g.id) ?? null;
        const ids = entries.flatMap(e => ('node' in e ? [e.node] : []));
        const stored = await this.stored(ids);
        const decoded = await this.decoded(ids.map(id => stored.get(id)), { shown: true });
        const messages = new Map(ids.map((id, i) => [id, decoded[i]]));
        return entries.map(e => {
            if ('greeting' in e) {
                const { card, id, text } = e.greeting;
                const o = { name: speakers.get(card)?.name ?? '', speaker: String(card), is_user: false, is_system: false, mes: text, extra: { greeting_id: id } };
                return { ...swipeEntry(null, o, false), greeting: greetingOf(e.greeting), written: writtenOf(e.greeting) };
            }
            const row = stored.get(e.node);
            const message = messages.get(e.node) ?? {};
            const holds = e.holds !== null && message.extra?.greeting_edited !== true ? e.holds : null;
            const entry = { ...swipeEntry(this.externalId(row), message, false), is_system: !!message.is_system, greeting: holds ? greetingOf(holds) : null, ...(holds ? { written: writtenOf(holds) } : {}) };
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
        const { head, index } = await this.openingShown(tree, await this.knownActorIds(actor));
        const swipeListHead = { has_saved_chats: head.stored > 0, total: head.total, stored: head.stored, default_index: index };
        const width = Number.isInteger(range.limit) ? /** @type {number} */ (range.limit) : 11;
        const from = Number.isInteger(range.offset) ? Math.max(0, /** @type {number} */ (range.offset)) : Math.max(0, index - Math.floor(width / 2));
        const to = Math.min(head.total, from + width);
        const page = to > from ? (await this.openings(tree, { from, limit: to - from })).entries : [];
        return { ...swipeListHead, offset: from, swipes: await this.openingSwipes(tree, page) };
    }

    /**
     * Which of a history's openings a tab shows.
     * @param {bigint} tree
     * @param {{ user: bigint | null, session: bigint | null }} who
     * @returns {Promise<{ head: Openings, index: number }>}
     */
    async openingShown(tree, { user, session }) {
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
        return { head, index: Math.max(0, defaultIndex) };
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
     * Goes to where the tab was last in the history, else to where it was used last. A tab that is there stays.
     * @param {bigint} tree
     * @param {Actor & { session: string }} actor
     * @returns {Promise<{ ok: boolean, reason?: string }>}
     */
    async goBackTo(tree, actor) {
        if ((await this.pointer(actor.session))?.tree === tree) return { ok: true };
        const lands = await this.landingOf(tree, actor);
        if (lands !== null) return this.goTo({ tree, node_id: lands, actor });
        const chosen = await this.cardChoice(tree, await this.knownActorIds(actor));
        return this.chooseCardGreeting({ tree, greeting: chosen && { card: chosen.card, id: chosen.id }, epoch: chosen?.epoch ?? 0, actor });
    }

    /**
     * @param {bigint} tree
     * @param {Actor} actor
     * @returns {Promise<string | null>}
     */
    async landingOf(tree, actor) {
        const lands = await this.landingId(tree, actor);
        return lands === null ? null : (await this.externalIds([lands]))[0];
    }

    /**
     * @param {bigint} tree
     * @param {Actor} actor
     * @returns {Promise<bigint | null>}
     */
    async landingId(tree, actor) {
        const { user, session } = await this.knownActorIds(actor);
        return this.store.chatQuery('landing', { tree, ...(session === null ? {} : { session }), ...(user === null ? {} : { user }) });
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
     * @param {Record<string, any> | Record<string, any>[]} p.contents
     * @param {InsertPosition} [p.insertAt] position of the first opening; the rest follow in order (with `from`, each
     *   is a version of that opening)
     * @param {Actor} p.actor
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     * @param {string} [p.keep] actor session whose view must not change; if it has no place in the tree it is pinned to
     *   its current landing spot, since new openings could move it
     * @returns {Promise<{ ok: true, node_ids: (string | null)[], added: number, total: number }>}
     */
    addFirstMessages({ tree, contents, insertAt = LAST, actor, writer = null, keep }) {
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
                const content = await this.contentToStore(null, given, greetings, writer);
                if (!String(content?.mes ?? '').trim()) {
                    ids.push(null);
                    continue;
                }
                const time = now + added;
                const { id, made } = await placing.add(null, await this.identityOf(content, []),
                    () => this.newMessageRecords(records, tree, null, content, { time, session: null, user, sendKey: null }));
                ids.push(id);
                if (!made) continue;
                records.push(...('last' in insertAt ? this.rootPlacement(id, content, user, null, false) : placed(id)));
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
     * @param {bigint | null} parent null for a first message
     * @param {Record<string, any>} given
     * @param {TreeGreeting[]} greetings read only for a first message
     * @param {import('./message-authorship.js').MessageWriter | null} writer
     */
    async contentToStore(parent, given, greetings, writer) {
        return authoredContent(null, parent === null ? await this.greetingDated(linkedToCard(given, greetings)) : given, writer);
    }

    /**
     * Dates an opening that holds a greeting with the greeting's text write time. Unchanged if it holds none or the time
     * is unknown.
     * @param {Record<string, any>} content
     * @returns {Promise<Record<string, any>>}
     */
    async greetingDated(content) {
        const card = greeterOf(content);
        if (card === null || content.extra?.greeting_hash === undefined) return content;
        const ms = (await this.people.greetingTimes([card])).get(card)?.get(content.extra.greeting_id);
        return ms === undefined ? content : { ...content, send_date: new Date(ms).toISOString() };
    }

    /**
     * Pushes the records for a new message, excluding its list place.
     * @param {object[]} records
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @param {Record<string, any>} content from `contentToStore`
     * @param {{ time: number, session: bigint | null, user: bigint, sendKey: Buffer | null }} at
     * @returns {Promise<bigint>} new message id
     */
    async newMessageRecords(records, tree, parent, content, { time, session, user, sendKey }) {
        const id = this.next.message++;
        records.push(...messageRecords(id, encodeMessage(content, time, await this.speakerOf(content)), { parent, owner: tree, time, session, user, sendKey }));
        this.keyNew(records, id);
        return id;
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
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
     * @param {string[]} [p.passesOver] messages these stand in for, for `followersMoved`
     * @returns {Promise<{ ok: boolean, reason?: string, node_ids: string[], already_stored?: string[], same?: string[] }>}
     *   `same`: those of `node_ids` that were there before, the same words at the same place, and not for their send key
     */
    appendMessages({ tree, after, contents, sendKeys = [], changes = [], author = AUTHOR.user, ref = null, insertAt = LAST, actor, draftSent = null, writer = null, writers = [], passesOver = [] }) {
        return this.serialized(tree, async () => {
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
            const same = [];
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
                const content = await this.contentToStore(cursor, given, greetings, writers[i] ?? writer);
                state ??= await this.stateMap(tree, cursor);
                const produced = producedChanges(changes[i], state);
                const time = now + i;
                const parent = cursor;
                const { id, made } = await placing.add(parent, await this.identityOf(content, produced),
                    () => this.newMessageRecords(records, tree, parent, content, { time, session, user, sendKey: key }));
                if (!made) {
                    if (session !== null && i === contents.length - 1) records.push(...this.moveTo(session, user, cursor, id));
                    same.push(id);
                    ids.push(id);
                    cursor = id;
                    state = null;
                    continue;
                }
                if (i === 0 && after === null && 'last' in insertAt) records.push(...this.rootPlacement(id, content, user, session, false));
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
            // Sent again, the box may hold newer text; the same words said anew at the same place are one message, but sent.
            if (end !== undefined && !already.includes(end) && draftSent !== null) {
                const base = baseOf(draftSent.text, draftSent.changes);
                const now = await this.draftAt(draftSent.owner);
                const record = base === null ? null : draftRecord(draftSent.owner, now, draftAfterSend(base, now.text, draftSent.text), { user, ...(session === null ? {} : { session }) }, draftSent);
                if (record !== null) records.push(record);
            }
            if (end !== undefined && passesOver.length) records.push(...await this.followersMoved((await this.messageIds(passesOver)).filter(id => id !== null), end));
            await placing.finish();
            if (records.length) await this.store.commit(records);
            const external = await this.externalIds(ids);
            const appendedIds = { ok: true, node_ids: external };
            if (already.length) appendedIds.already_stored = already.map(id => external[ids.indexOf(id)]);
            if (same.length) appendedIds.same = same.map(id => external[ids.indexOf(id)]);
            return appendedIds;
        });
    }

    /**
     * @param {bigint} tree
     * @returns {Promise<CardGreetings>}
     */
    async cardGreetings(tree) {
        const characters = await this.people.greeters(tree);
        const speakers = await this.people.speakers(characters);
        /** @type {CardGreetings} */
        const card = { greetings: [], ids: [], cards: [], epochs: [], defaultAt: null };
        let first = true;
        for (const character of characters) {
            const model = await this.people.greetingModel(character);
            if (!model || model.greetings.length === 0) continue;
            if (first) {
                const at = model.greetings.findIndex(g => g.id === model.defaultId);
                card.defaultAt = at < 0 ? null : card.ids.length + at;
                first = false;
            }
            for (const g of model.greetings) {
                card.greetings.push({ name: speakers.get(character)?.name ?? '', speaker: String(character), is_user: false, is_system: false, mes: g.text, extra: {} });
                card.ids.push(g.id);
                card.cards.push(character);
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
        const keys = await this.identityKeys(card.greetings.map(g => contentProbe(g, [])));
        const k = keys.findIndex((key, i) => key === identity && !isSelf(i));
        if (k < 0) return null;
        const held = await this.store.chatQuery('standin', { tree, group: greetingGroup(card.cards[k], card.ids[k]) });
        return held !== null ? null : { greeting: { card: card.cards[k], id: card.ids[k] }, epoch: card.epochs[k] };
    }

    /**
     * @param {SameSwipe} same
     * @returns {Promise<{ node_id: string } | { greeting_id: number, speaker: string }>}
     */
    async sameNamed(same) {
        if ('node' in same) return { node_id: /** @type {string} */ ((await this.externalIds([same.node]))[0]) };
        return { greeting_id: same.greeting.id, speaker: String(same.greeting.card) };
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
     * @param {GreetingRef} greeting
     * @param {bigint} user
     * @param {bigint} session
     * @param {import('./message-authorship.js').MessageWriter | null} writer
     * @param {Placement} placing the commit's placement
     * @returns {Promise<bigint>} opening id
     */
    async storedGreeting(tree, greeting, user, session, writer, placing) {
        const records = placing.records;
        const card = await this.cardGreetings(tree);
        const k = ChatEngine.greetingAt(card, greeting);
        if (k < 0) throw new Error(`no greeting ${greeting.id} of character ${greeting.card}`);
        const given = storedForm(card.greetings[k]);
        const greetings = ChatEngine.treeGreetings(card);
        const content = await this.contentToStore(null, { ...given, extra: { ...given.extra, greeting_id: greeting.id } }, greetings, writer);
        const { id, made } = await placing.add(null, await this.identityOf(content, []),
            () => this.newMessageRecords(records, tree, null, content, { time: this.now(), session, user, sendKey: null }));
        if (made) records.push(...this.rootPlacement(id, content, user, session, false));
        return id;
    }

    /**
     * For unstored `content` being typed under `after` (null: a first message over the greeting it names, if any):
     * if a sibling already has that text, shows it in the session, unless `typing`.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.after
     * @param {Record<string, any>} p.content
     * @param {boolean} p.typing
     * @param {Actor} p.actor
     * @returns {Promise<{ node_id: string } | { greeting_id: number, speaker: string } | null>} the sibling with that text
     */
    showSameSwipe({ tree, after, content, typing, actor }) {
        return this.serialized(tree, async () => {
            if (typeof content?.mes !== 'string') return null;
            const parent = after === null ? null : (await this.messageOf(tree, after))?.id;
            if (parent === undefined) return null;
            const greetingId = content?.extra?.greeting_id;
            const card = greeterOf(content);
            const self = parent === null && card !== null && Number.isInteger(greetingId) ? { greeting: { card, id: greetingId } } : {};
            const same = await this.sameSwipe(tree, parent, await this.identityOf(content, []), self);
            if (same === null) return null;
            if (!typing) {
                const records = [];
                const { user, session } = await this.actorIds(actor, records);
                if (session === null) throw new Error('showSameSwipe requires a session');
                records.push(...await this.showRecords(tree, parent, same, user, session));
                if (records.length) await this.store.commit(records);
            }
            return this.sameNamed(same);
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
        const greeting = defaultGreeting?.greeting;
        return greeting ? { tree, group: greetingGroup(BigInt(greeting.speaker), greeting.id) } : { tree };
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
            /** @type {object[]} */
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            const now = await this.draftAt(owner);
            const draft = mergeDraft(base, now.text, save.text);
            const record = draftRecord(owner, now, draft, { user, ...(session === null ? {} : { session }) }, save);
            if (record !== null) await this.store.commit([...records, record]);
            return draft;
        });
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} at
     * @returns {Promise<Map<string, string>>} everything the point holds, by key, as stored
     */
    async stateMap(tree, at) {
        const state = /** @type {{ field: string, json: string }[]} */ (await this.store.chatQuery('state', { tree, ...(at === null ? {} : { at }) }));
        return new Map(state.map(e => [e.field, e.json]));
    }

    /**
     * Whether an edit moves an opening: to another greeting group, or into the greeting-holder slot by starting to hold
     * its greeting.
     * @param {bigint} tree
     * @param {Record<string, any>} before
     * @param {Record<string, any>} after
     */
    async regrouped(tree, before, after) {
        const group = openingGroup(after);
        if (group !== openingGroup(before)) return true;
        if (group === 0n) return false;
        const card = greeterOf(after);
        const text = ChatEngine.treeGreetings(await this.cardGreetings(tree)).find(g => g.card === card && g.id === after.extra.greeting_id)?.text;
        return text !== undefined && after.mes === text && before.mes !== text;
    }

    /**
     * Places a new or regrouped opening last in its greeting group; the store puts that right before the greeting
     * holder unless it is the holder (`messagePlace`). Openings from no greeting go last in group 0.
     * @param {bigint} id
     * @param {Record<string, any>} content
     * @param {bigint} user
     * @param {bigint | null} session
     * @param {boolean} moving regroup of an already placed opening; group 0 then needs a record too
     * @returns {object[]}
     */
    rootPlacement(id, content, user, session, moving) {
        const group = openingGroup(content);
        if (group === 0n && !moving) return [];
        return [{ kind: 'messagePlace', message: id, first: false, group, user, ...(session === null ? {} : { session }) }];
    }

    /**
     * As `rootPlacement`, for one that only a tab's line goes through: the last of a greeting's openings can stand in for
     * the greeting at the start, where every tab would get it, so this one goes before it.
     * @param {bigint} tree
     * @param {bigint} id
     * @param {Record<string, any>} content
     * @param {bigint} user
     * @param {bigint | null} session
     * @returns {Promise<object[]>}
     */
    async besidePlacement(tree, id, content, user, session) {
        const group = openingGroup(content);
        const { last } = group === 0n ? { last: null } : await this.store.chatQuery('rootGroup', { tree, group });
        if (last === null) return this.rootPlacement(id, content, user, session, false);
        const before = await this.siblingBefore(tree, last, null);
        const [place] = before === null ? [] : await this.store.chatQuery('ranks', { ids: [before] });
        const where = place && BigInt(place.group) === group ? { first: false, after: before } : { first: true };
        return [{ kind: 'messagePlace', message: id, ...where, group, user, ...(session === null ? {} : { session }) }];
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
        const enc = encodeMessage(content, stored.time, speaker);
        const records = [];
        if (enc.flags !== withoutSpeakerFlags(stored.flags)) enc.values.set(META.flags, JSON.stringify(enc.flags));
        before.delete(META.speaker);
        before.delete(META.described);
        if (enc.speaker !== stored.speaker)
            records.push({
                kind: 'jsonValue',
                message: id,
                field: META.speaker,
                json: JSON.stringify(String(enc.speaker)),
            });
        const storedName = before.has(META.nameFromSpeaker)
            ? null
            : (stored.texts.find((t) => t.field === TOP.name)?.text ?? stored.name);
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
     * stored first when `s` has children, also in the recycle bin, or bookmarks; otherwise `s` is deleted and the session shows the greeting.
     * Afterward the session shows `same` with the line it showed below `s`.
     * @param {Placement} placing
     * @param {bigint} tree
     * @param {any} s edited stored message
     * @param {SameSwipe} same
     * @param {{ user: bigint, session: bigint }} who
     * @param {import('./message-authorship.js').MessageWriter | null} writer
     * @returns {Promise<SameSwipe>} merge target
     */
    async mergeEdited(placing, tree, s, same, { user, session }, writer) {
        const records = placing.records;
        /** @type {bigint} */
        let target;
        if ('node' in same) target = same.node;
        else {
            if (!(await placing.kids(s.id)).size && !(await placing.binnedBelow(s.id)).length && !(await this.store.chatQuery('bookmarksAt', { message: s.id })).length) {
                records.push(...await this.showRecords(tree, s.parent, same, user, session));
                placing.remove(s.id);
                return same;
            }
            target = await this.storedGreeting(tree, same.greeting, user, session, writer, placing);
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
     * @param {{ node_id: string, content?: Record<string, any>, patch?: Record<string, any>, unset?: string[], changes?: StateOp[] | null, finished?: boolean }[]} p.edits
     * @param {number} [p.author]
     * @param {string | null} [p.ref]
     * @param {Actor} p.actor
     * @param {((content: Record<string, any>) => Record<string, any>) | null} [p.asStart]
     *   overrides how first messages are written (default: against the stored card)
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     */
    editMessages({ tree, edits, author = AUTHOR.user, ref = null, actor, asStart = null, writer = null }) {
        return this.serialized(tree, async () => {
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
                const started = patched === null || s.parent !== null ? patched
                    : asStart ? asStart(patched) : editedStart(now, patched, ChatEngine.treeGreetings(await this.cardGreetings(tree)));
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
                const produced = producedChanges(edit.changes, await this.stateMap(tree, id));
                const [before] = await placing.storedKeys([id]);
                const key = await this.identityOf(next, produced, id);
                const parent = await placing.parentOf(id);
                /** @type {SameSwipe | null} */
                let same = null;
                if (key !== before) {
                    const node = await placing.match(parent, key, id);
                    same = node !== null ? { node } : parent === null ? await this.sameGreeting(tree, key, {}) : null;
                }
                if (same !== null) {
                    if (edit.finished !== true || session === null) {
                        rejected.push({ node_id: edit.node_id, reason: 'an alternative with this text already exists', same: await this.sameNamed(same) });
                        continue;
                    }
                    went.push({ node_id: edit.node_id, same: await this.mergeEdited(placing, tree, s, same, { user, session }, writer) });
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
                const changed = this.editRecords(s, next, await this.speakerOf(next));
                for (const r of changed) {
                    if (session !== null) Object.assign(r, { session, user });
                    else Object.assign(r, { user });
                }
                records.push(...changed);
                if (s.parent === null && changed.length) roots.add(id);
                if (s.parent === null && await this.regrouped(tree, now, next)) {
                    records.push(...this.rootPlacement(id, next, user, session, true));
                }
                applied++;
            }
            await placing.finish();
            const rootsEdited = [...roots].some(id => !placing.gone(id));
            if (records.length) await this.store.commit(records);
            const first_message_edit = rootsEdited ? { revision: this.revision() } : undefined;
            const sameTextSwipes = await Promise.all(went.map(async w => ({ node_id: w.node_id, same: await this.sameNamed(w.same) })));
            return { ok: true, applied, rejected, sameTextSwipes, ...(first_message_edit ? { first_message_edit } : {}) };
        });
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
     * @param {boolean} [p.isEnd] the tab's line ends at `node_id`, whatever is below it
     * @returns {Promise<{ ok: boolean, reason?: string }>}
     */
    goTo({ tree, node_id, actor, isEnd }) {
        return this.serialized(tree, () => this.goToNow({ tree, node_id, actor, isEnd }));
    }

    /**
     * `goTo` for callers already serialized on the tree.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.node_id
     * @param {Actor} p.actor
     * @param {boolean} [p.passesOver] bookmarks that follow the tab's line go along if it ends at another version now
     * @param {boolean} [p.isEnd]
     * @returns {Promise<{ ok: boolean, reason?: string }>}
     */
    async goToNow({ tree, node_id, actor, passesOver = false, isEnd = false }) {
        if (node_id === null) return this.chooseCardGreetingNow({ tree, greeting: null, epoch: 0, actor });
        const s = await this.messageOf(tree, node_id);
        if (!s) return { ok: false, reason: 'unknown node' };
        const records = [];
        const { user, session } = await this.actorIds(actor, records);
        if (session === null) throw new Error('goTo requires a session');
        const moves = isEnd
            ? [this.moveTo(session, user, s.parent, s.id)[0], { kind: 'pointerMove', session, user, target: s.id }]
            : await this.selectRecords(tree, s.parent, s.id, user, session);
        const [now] = await this.store.chatQuery('sessions', { ids: [session] });
        const shown = await this.store.chatQuery('followed', { tree, ...(s.parent === null ? {} : { at: s.parent }), session, user });
        if (now?.tree === tree && now.at === moves[1].target && shown === s.id) return { ok: true };
        records.push(...moves);
        if (passesOver && now?.tree === tree && now.at !== null && moves[1].target === s.id) {
            const left = (await this.stored([now.at])).get(now.at);
            if (left?.parent === s.parent) records.push(...await this.followersMoved([left.id], s.id));
        }
        await this.store.commit(records);
        return { ok: true };
    }

    /**
     * Records that take the bookmarks that follow a line from messages passed over to where the line ends instead.
     * @param {bigint[]} from those that something follows keep theirs
     * @param {bigint} to
     * @returns {Promise<object[]>}
     */
    async followersMoved(from, to) {
        const ends = [...(await this.stored(from)).values()].filter(s => s.replies === 0 && s.id !== to);
        const ids = (await Promise.all(ends.map(({ id }) => this.store.chatQuery('bookmarksAt', { message: id })))).flat();
        /** @type {{ id: bigint, mode: number }[]} */
        const bookmarks = ids.length ? await this.store.chatQuery('bookmarks', { ids }) : [];
        const time = this.now();
        return bookmarks.filter(({ mode }) => mode === MODE.following).map(({ id }) => ({ kind: 'positionMove', id, time, at: to }));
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
            { kind: 'greetingChoice', session, user, tree, card: greeting?.card ?? 0n, index },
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
     * Puts a message between two for every line that goes through both.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.after null: the start
     * @param {string} p.before
     * @param {Record<string, any>} p.content
     * @param {string | null} [p.sendKey]
     * @param {Actor} p.actor
     * @param {import('./message-authorship.js').MessageWriter | null} [p.writer]
     */
    graftMessage({ tree, after, before, content: given, sendKey = null, actor, writer = null }) {
        return this.serialized(tree, async () => {
            /** @type {object[]} */
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            if (sendKey) {
                const [stored] = await this.store.chatQuery('sent', { owner: tree, keys: [Buffer.from(sendKey, 'utf8')] });
                if (stored !== null) return { ok: true, node_id: (await this.externalIds([stored]))[0], already_stored: true };
            }
            const above = after === null ? null : await this.messageOf(tree, after);
            const below = await this.messageOf(tree, before);
            if (after !== null && !above) return { ok: false, reason: 'unknown after node' };
            if (!below) return { ok: false, reason: 'unknown before node' };
            const [a, b] = [above?.id ?? null, below.id];
            if (below.parent !== a) return { ok: false, reason: 'not adjacent' };
            const content = await this.contentToStore(a, given, a === null ? ChatEngine.treeGreetings(await this.cardGreetings(tree)) : [], writer);
            const [now] = session === null ? [null] : await this.store.chatQuery('sessions', { ids: [session] });
            const moves = session !== null && !(now?.tree === tree && now.at !== null && await this.store.chatQuery('within', { message: b, at: now.at }));
            const placing = new Placement(this, tree, { user, session }, records);
            placing.leaving(b);
            const time = this.now();
            const { id, made } = await placing.add(a, await this.identityOf(content, []),
                () => this.newMessageRecords(records, tree, a, content, { time, session: moves ? session : null, user, sendKey: sendKey ? Buffer.from(sendKey, 'utf8') : null }));
            if (!made && moves) records.push(...this.moveTo(session, user, a, id));
            records.push({ kind: 'messagePlace', message: id, after: b, first: false, user, ...(session === null ? {} : { session }) });
            const under = await placing.move(b, id);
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
     * @param {EditPlan} plan
     * @param {{ user: bigint, session: bigint | null }} who
     * @param {object[]} keys
     * @returns {Promise<EditOutcome>}
     */
    async applyEdit({ roots, records: before = [], copies = [], put = [], made = [], moved = [] }, who, keys) {
        const actorPart = { user: who.user, ...(who.session === null ? {} : { session: who.session }) };
        const time = this.now();
        const [first] = roots;
        const item = first === undefined ? null : { message: /** @type {string} */ ((await this.externalIds([first]))[0]) };
        // Read before the commit: one in the recycle bin has no node id.
        const places = moved.flatMap(({ message, under, after }) => [message, under, ...(after === null ? [] : [after])]);
        const names = new Map((await this.externalIds(places)).map((name, i) => [places[i], /** @type {string} */ (name)]));
        const nameOf = (/** @type {bigint} */ id) => /** @type {string} */ (names.get(id));
        const binned = roots.map(message => ({ kind: 'binned', message, ...(message === first ? {} : { withMessage: first }), ...actorPart, time }));
        if (before.length || binned.length) await this.store.commit([...keys, ...before, ...binned]);
        const [firstMade, lastMade] = made.length ? /** @type {string[]} */ (await this.externalIds([made[0], made[made.length - 1]])) : [];
        /** @type {CutUndo} */
        const undo = {
            moved: moved.map(({ message, under, after }) => ({ message: nameOf(message), under: nameOf(under), after: after === null ? null : nameOf(after) })),
            made: made.length ? { first: firstMade, last: lastMade } : null,
        };
        return {
            ok: true,
            item,
            ...(copies.length ? { copied: await this.copiedIds(copies) } : {}),
            ...(put.length ? { put: /** @type {string[]} */ (await this.externalIds(put)) } : {}),
            ...(moved.length || made.length ? { undo } : {}),
        };
    }

    /**
     * @param {bigint} tree
     * @param {bigint} id
     * @param {bigint | null} parent of `id`; null: the start
     * @returns {Promise<bigint | null>} what `id` comes after among the messages under `parent`
     */
    async siblingBefore(tree, id, parent) {
        const siblings = await this.children(tree, parent);
        return siblings[siblings.indexOf(id) - 1] ?? null;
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
     * The messages a tab shows as its line. A tab at a start isn't at any, but shows the message that stands there for a
     * greeting, as every other tab at that start does.
     * @param {bigint} tree
     * @param {{ user: bigint, session: bigint | null }} who
     * @returns {Promise<{ path: bigint[], isAt: boolean } | null>} `isAt`: whether the tab is at its end; null if the tab is
     *   in another history
     */
    async shownPath(tree, who) {
        const path = await this.currentPath(tree, who.session);
        if (path === null) return null;
        if (path.length) return { path, isAt: true };
        const { index } = await this.openingShown(tree, who);
        const [shown] = (await this.openings(tree, { from: index, limit: 1 })).entries;
        return shown && 'node' in shown ? { path: [shown.node], isAt: false } : { path, isAt: true };
    }

    /**
     * @param {EditRequest} p
     * @param {(who: { user: bigint, session: bigint | null }) => Promise<EditPlan | { ok: false, reason: string }>} plan
     * @returns {Promise<EditOutcome>}
     */
    edit({ tree, actor }, plan) {
        return this.serialized(tree, async () => {
            /** @type {object[]} */
            const keys = [];
            const who = await this.actorIds(actor, keys);
            const planned = await plan(who);
            return 'ok' in planned ? planned : this.applyEdit(planned, who, keys);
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
     * Puts a start and everything that follows it in the recycle bin.
     * @param {EditRequest} p
     * @returns {Promise<EditOutcome>}
     */
    deleteStart({ tree, actor }) {
        return this.serialized(tree, async () => {
            /** @type {object[]} */
            const records = [];
            const { user, session } = await this.actorIds(actor, records);
            await this.store.commit([...records, { kind: 'binned', entity: tree, user, ...(session === null ? {} : { session }), time: this.now() }]);
            return { ok: true, item: { entity: String(tree) } };
        });
    }

    /**
     * @param {EditRequest & { node_id: string | null }} p `node_id` null: the start
     */
    deleteBelow(p) {
        return this.edit(p, async () => {
            if (p.node_id === null) return { roots: await this.children(p.tree, null) };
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
        return this.edit(p, async (who) => {
            const range = await this.cutRange(p, who);
            if ('ok' in range) return range;
            const { path, isAt, fi, li } = range;
            if (!isAt) return { ok: false, reason: 'shown at the start' };
            return this.apart(p.tree, { path, isAt, from: fi, to: li + 1 }, [], who);
        });
    }

    /**
     * Ends the tab's line above a message, or at it. What only this line had goes to the recycle bin.
     * @param {EditRequest & { node_id: string | null, isKept: boolean }} p `node_id` null: the start. `isKept`: the line
     *   ends at it
     */
    cutEnd({ tree, actor, node_id, isKept }) {
        return this.edit({ tree, actor }, async (who) => {
            const at = node_id === null ? null : await this.onLine(tree, node_id, who);
            if (at && 'ok' in at) return at;
            if (at && !at.isAt) return isKept ? { roots: [] } : { ok: false, reason: 'shown at the start' };
            const path = at ? at.path : await this.currentPath(tree, who.session);
            if (!path) return { ok: false, reason: 'not on the path' };
            const from = at ? at.index + (isKept ? 1 : 0) : 0;
            return from === path.length ? { roots: [] } : this.apart(tree, { path, isAt: true, from, to: path.length }, [], who);
        });
    }

    /**
     * Puts `instead` in the place of a part of the tab's line, for that line alone: what follows moves if only this line
     * has it, else it is copied.
     * @param {bigint} tree
     * @param {{ path: bigint[], isAt: boolean, from: number, to: number }} part of `path` (`shownPath`), from index `from` to
     *   before `to`; where they are equal, `instead` goes in between. Something is put instead if not `isAt`
     * @param {{ of?: bigint, put: (placing: Placement, under: bigint | null) => Promise<bigint> }[]} instead messages to put,
     *   each under the one before. `of`: the message of `path` it stands for. Without any, what only this line had of the
     *   part goes to the recycle bin; otherwise it stays.
     * @param {{ user: bigint, session: bigint | null }} who
     * @returns {Promise<EditPlan>}
     */
    async apart(tree, { path, isAt, from, to }, instead, { user, session }) {
        const end = path.length - 1;
        const stored = await this.stored(path);
        const replies = (/** @type {number} */ i) => stored.get(path[i]).replies;
        // The first message that moves; those before it are copied.
        let k = end + 1;
        if (isAt && to <= end && replies(end) === 0) {
            k = end;
            while (k > to && replies(k - 1) === 1) k--;
        }
        const before = from > 0 ? path[from - 1] : null;
        const isCut = !instead.length;
        const place = isCut && k <= end ? { message: path[k], under: path[k - 1], after: await this.siblingBefore(tree, path[k], path[k - 1]) } : null;
        /** @type {bigint[]} */
        const roots = [];
        if (isCut && replies(to - 1) - (k === to && k <= end ? 1 : 0) <= 0) {
            let t = to - 1;
            while (t > from && replies(t - 1) === 1) t--;
            roots.push(path[t]);
        }
        /** @type {object[]} */
        const records = [];
        const placing = new Placement(this, tree, { user, session }, records);
        placing.deleting(roots);
        if (k <= end) placing.leaving(path[k]);
        /** @type {[bigint, bigint][]} */
        const copies = [];
        /** @type {bigint[]} */
        const line = [];
        let under = before;
        for (const { of, put } of instead) {
            under = await put(placing, under);
            line.push(under);
            if (of !== undefined) copies.push([of, under]);
        }
        const put = [...line];
        const firstNew = this.next.message;
        /** @type {bigint[]} */
        const made = [];
        for (let i = to; i < k; i++) {
            under = await this.addCopy(placing, stored.get(path[i]), under, user);
            if (isCut && under >= firstNew) made.push(under);
            copies.push([path[i], under]);
            line.push(under);
        }
        if (k <= end) {
            const at = await placing.move(path[k], under);
            if (at === path[k] && under === before)
                records.push({
                    kind: 'messagePlace',
                    message: path[k],
                    after: path[from],
                    first: false,
                    user,
                    ...(session === null ? {} : { session }),
                });
            line.push(at);
        }
        line.forEach((message, i) =>
            records.push(
                this.moveTo(/** @type {bigint} */ (session), user, i === 0 ? before : line[i - 1], message)[0],
            ),
        );
        const newEnd = k <= end ? placing.survivor(path[end]) : under;
        if (newEnd !== path[end]) {
            records.push(
                newEnd === null
                    ? { kind: 'pointerRoot', session, user, tree, time: this.now() }
                    : { kind: 'pointerMove', session, user, target: newEnd },
            );
            if (!isCut && newEnd !== null) {
                records.push(...await this.draftMoved({ message: path[end] }, { message: newEnd }, { user, session }));
                if (to > end) records.push(...await this.followersMoved([path[end]], newEnd));
            }
        }
        await placing.finish();
        return { roots, records, copies, put, made, moved: place && !placing.gone(place.message) ? [place] : [] };
    }

    /**
     * Records that take what is typed under `from` to `to`, unless something is typed there.
     * @param {DraftOwner} from
     * @param {DraftOwner} to
     * @param {{ user: bigint, session: bigint | null }} who
     * @returns {Promise<object[]>}
     */
    async draftMoved(from, to, { user, session }) {
        const [typed, there] = await Promise.all([this.draftAt(from), this.draftAt(to)]);
        if (typed.text === '' || there.text !== '') return [];
        const who = { user, ...(session === null ? {} : { session }) };
        return [draftRecord(to, there, typed.text, who, {}), draftRecord(from, typed, '', who, {})].filter(
            (record) => record !== null,
        );
    }

    /**
     * Copies a stored message to under `under`, with what it holds.
     * @param {Placement} placing
     * @param {any} s
     * @param {bigint | null} under
     * @param {bigint} user
     * @param {{ changes?: ProducedChange[], author?: number, described?: string }} [differing] `changes` to what it
     *   holds. `described`: as in `META.described`, '' for nothing; a copy is another state, so by default nothing.
     * @returns {Promise<bigint>} the copy, or the message like it that is there
     */
    async addCopy(placing, s, under, user, { changes = [], author = AUTHOR.user, described = '' } = {}) {
        const [stored] = await this.decoded([s]);
        // In another history, it can be the only opening.
        const content = under === null && s.owner === placing.tree ? besideGreeting(stored) : stored;
        const probe = contentProbe(content, changes, s.id);
        probe.values.push({ field: META.described, json: described });
        const [key] = await this.identityKeys([probe]);
        const { id } = await placing.add(under, key, async () => {
            const id = this.next.message++;
            const values = content === stored ? s.values : extraValues(s.values, content);
            placing.records.push(...(await this.copyRecords({ ...s, values }, id, placing.tree, under, user)));
            this.keyNew(placing.records, id);
            if (described !== '')
                placing.records.push({ kind: 'jsonValue', message: id, field: META.described, json: described });
            placing.records.push(
                ...this.changeRecords(
                    changes,
                    { message: id },
                    { user, session: placing.actorPart.session ?? null },
                    author,
                ),
            );
            if (under === null) placing.records.push(...(await this.besidePlacement(placing.tree, id, content, user, null)));
            return id;
        });
        return id;
    }

    /**
     * @param {ProducedChange[]} changes
     * @param {{ tree: bigint } | { message: bigint }} where
     * @param {{ user: bigint, session: bigint | null }} who
     * @param {number} author
     * @returns {object[]}
     */
    changeRecords(changes, where, { user, session }, author) {
        const time = this.now();
        return changes.map(({ key, json }) => ({
            kind: 'stateChange',
            id: this.next.change++,
            ...where,
            time,
            author,
            key,
            user,
            ...(session === null ? {} : { session }),
            ...(json === null ? {} : { value: json }),
        }));
    }

    /**
     * Where in the tab's line a message is.
     * @param {bigint} tree
     * @param {string} node_id
     * @param {{ user: bigint, session: bigint | null }} who
     * @returns {Promise<{ path: bigint[], isAt: boolean, index: number, stored: any } | { ok: false, reason: string }>}
     *   `isAt`: as for `shownPath`
     */
    async onLine(tree, node_id, who) {
        const stored = await this.messageOf(tree, node_id);
        if (!stored) return { ok: false, reason: 'unknown node' };
        const shown = await this.shownPath(tree, who);
        const index = shown ? shown.path.indexOf(stored.id) : -1;
        return !shown || index < 0 ? { ok: false, reason: 'not on the path' } : { ...shown, index, stored };
    }

    /**
     * Whether the line that ends at `end` goes through a state.
     * @param {bigint | null} end null: at the start
     * @param {string | null} node_id null: the start
     * @returns {Promise<boolean>}
     */
    async goesThrough(end, node_id) {
        if (node_id === null) return true;
        const [message] = end === null ? [null] : await this.messageIds([node_id]);
        return message !== null && (message === end || this.store.chatQuery('within', { message, at: end }));
    }

    /**
     * How many lines go through a message, or the start, besides the one the tab is on.
     * @param {bigint} tree
     * @param {bigint | null} at
     * @param {Actor} actor
     * @returns {Promise<number>}
     */
    async otherLines(tree, at, actor) {
        const { session } = await this.knownActorIds(actor);
        const [now] = session === null ? [null] : await this.store.chatQuery('sessions', { ids: [session] });
        const end = now?.tree === tree ? now.at : null;
        return this.store.chatQuery('otherLines', {
            tree,
            ...(at === null ? {} : { at }),
            ...(end === null ? {} : { end }),
        });
    }

    /**
     * Puts a copy of a message with these changes in its place, for the tab's line alone.
     * @param {EditRequest & { node_id: string, author?: number, described?: string, change: ChangeHeld }} p
     *   `described`: as for `addCopy`; default as the message is described
     */
    changeApart({ tree, actor, node_id, author, described, change }) {
        return this.edit({ tree, actor }, async (who) => {
            const at = await this.onLine(tree, node_id, who);
            if ('ok' in at) return at;
            const { path, isAt, index, stored } = at;
            const held = await this.stateMap(tree, stored.id);
            const changes = producedChanges(await change(new Map(held)), held);
            const kept =
                stored.values.find((/** @type {{ field: unknown }} */ v) => v.field === META.described)?.json ?? '';
            if (!changes.length && (described ?? kept) === kept) return { roots: [] };
            return this.apart(
                tree,
                { path, isAt, from: index, to: index + 1 },
                [
                    {
                        of: stored.id,
                        put: (placing, under) =>
                            this.addCopy(placing, stored, under, who.user, {
                                changes,
                                author,
                                described: described ?? kept,
                            }),
                    },
                ],
                who,
            );
        });
    }

    /**
     * Puts edited messages beside those of the tab's line, for that line alone.
     * @param {EditRequest & { edits: { node_id: string, patch?: Record<string, any>, unset?: string[] }[], writer?: import('./message-authorship.js').MessageWriter | null, ends?: boolean }} p
     *   `ends`: the line ends at the last of them from then on; what followed stays where it is, under the old one
     */
    editApart({ tree, actor, edits, writer = null, ends = false }) {
        return this.edit({ tree, actor }, async (who) => {
            /** @type {Map<number, typeof edits[number]>} */
            const asked = new Map();
            /** @type {bigint[]} */
            let path = [];
            let isAt = true;
            for (const edit of edits) {
                const at = await this.onLine(tree, edit.node_id, who);
                if ('ok' in at) return at;
                ({ path, isAt } = at);
                asked.set(at.index, edit);
            }
            const from = Math.min(...asked.keys());
            const to = Math.max(...asked.keys()) + 1;
            // As a line that ends there: nothing follows that would move or be copied.
            if (ends) path = path.slice(0, to);
            const stored = await this.stored(path.slice(from, to));
            const asStart = from === 0 ? await this.startWriter(tree) : null;
            /** @type {Parameters<ChatEngine['apart']>[2]} */
            const instead = [];
            /** Whether a change is to something that isn't part of a message's identity, such as what is attached. */
            let isUntold = false;
            for (let i = from; i < to; i++) {
                const s = stored.get(path[i]);
                const edit = asked.get(i);
                if (!edit) {
                    instead.push({ of: s.id, put: (placing, under) => this.addCopy(placing, s, under, who.user) });
                    continue;
                }
                const [now] = await this.decoded([s]);
                const patched = patchedContent(now, edit);
                if (patched === null) return { ok: false, reason: 'no content' };
                const next = await authoredContent(now, i === 0 && asStart ? besideGreeting(asStart(patched)) : patched, writer);
                if (now.mes && !next.mes) return { ok: false, reason: 'refused to blank stored text' };
                const isChanged = JSON.stringify(patched) !== JSON.stringify(storedForm(now));
                instead.push({
                    of: s.id,
                    put: async (placing, under) => {
                        const id = await this.addVersion(placing, s, next, under, who);
                        if (isChanged && id === s.id) isUntold = true;
                        return id;
                    },
                });
            }
            const plan = await this.apart(tree, { path, isAt, from, to }, instead, who);
            return isUntold ? { ok: false, reason: 'the same message' } : plan;
        });
    }

    /**
     * Adds a message like stored `s` that says `content` instead, and holds the same.
     * @param {Placement} placing
     * @param {any} s
     * @param {Record<string, any>} content
     * @param {bigint | null} under
     * @param {{ user: bigint, session: bigint | null }} who
     * @returns {Promise<bigint>}
     */
    async addVersion(placing, s, content, under, { user, session }) {
        const probe = contentProbe(content, [], s.id);
        probe.values.push({ field: META.described, json: '' });
        const [key] = await this.identityKeys([probe]);
        const { records } = placing;
        const { id } = await placing.add(under, key, async () => {
            const id = await this.newMessageRecords(records, placing.tree, under, content, {
                time: this.now(),
                session: null,
                user,
                sendKey: null,
            });
            records.push(...(await this.heldRecords(s.id, id, user)));
            const group = under === null ? await this.besidePlacement(placing.tree, id, content, user, session) : [];
            const place = { kind: 'messagePlace', message: id, first: false, from: s.id, user, ...(session === null ? {} : { session }) };
            records.push(...(group.length ? group : [place]));
            return id;
        });
        return id;
    }

    /**
     * Puts a message right before one of the tab's line, for that line alone.
     * @param {EditRequest & { before: string, content: Record<string, any>, sendKey?: string | null, writer?: import('./message-authorship.js').MessageWriter | null }} p
     */
    insertApart({ tree, actor, before, content: given, sendKey = null, writer = null }) {
        return this.edit({ tree, actor }, async (who) => {
            const at = await this.onLine(tree, before, who);
            if ('ok' in at) return at;
            const { path, isAt, index } = at;
            const above = index === 0 ? null : path[index - 1];
            const content = await this.contentToStore(above, given, above === null ? ChatEngine.treeGreetings(await this.cardGreetings(tree)) : [], writer);
            return this.apart(
                tree,
                { path, isAt, from: index, to: index },
                [
                    {
                        put: async (placing, under) =>
                            (
                                await placing.add(under, await this.identityOf(content, []), () =>
                                    this.newMessageRecords(placing.records, tree, under, content, {
                                        time: this.now(),
                                        session: null,
                                        user: who.user,
                                        sendKey: sendKey ? Buffer.from(sendKey, 'utf8') : null,
                                    }),
                                )
                            ).id,
                    },
                ],
                who,
            );
        });
    }

    /**
     * Takes the tab's line to another start. What no other line has goes there with everything beside and below it, its
     * bookmarks and the tabs that are in it, and its originals go to the recycle bin; the rest is copied.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {bigint} p.to
     * @param {bigint[]} p.path the line, not empty
     * @param {Actor} p.actor
     * @returns {Promise<{ moved: Record<string, string>, bookmarks: bigint[] }>} `moved`: the node ids of the messages that
     *   went along, to those they have there. `bookmarks`: those that did
     */
    async takeLine({ tree, to, path, actor }) {
        /** @type {object[]} */
        const records = [];
        const { user, session } = await this.actorIds(actor, records);
        if (session === null) throw new Error('takeLine requires a session');
        const placing = new Placement(this, to, { user, session }, records);
        const end = path[path.length - 1];
        const stored = await this.stored(path);
        const root =
            stored.get(end).replies === 0
                ? /** @type {bigint} */ (await this.store.chatQuery('lineStart', { at: end }))
                : null;
        /** @type {Map<bigint, bigint>} */
        const copies = new Map();
        /** @type {bigint | null} */
        let under = null;
        for (const id of path) {
            if (id === root) break;
            under = await this.addCopy(placing, stored.get(id), under, user);
            copies.set(id, under);
        }
        /** @type {bigint[]} */
        const bookmarks = [];
        /** @type {Set<bigint>} */
        const own = new Set();
        const time = this.now();
        const left = root === null ? [] : [{ id: root, under }];
        for (let each = left.pop(); each; each = left.pop()) {
            const { id } = each;
            const s = (await this.stored([id])).get(id);
            const described =
                s.values.find((/** @type {{ field: unknown }} */ v) => v.field === META.described)?.json ?? '';
            const copy = await this.addCopy(placing, s, each.under, user, { described });
            copies.set(id, copy);
            own.add(id);
            for (const bookmark of /** @type {bigint[]} */ (
                await this.store.chatQuery('bookmarksAt', { message: id })
            )) {
                bookmarks.push(bookmark);
                records.push({ kind: 'positionMove', id: bookmark, time, at: copy });
            }
            records.push(...(await this.draftMoved({ message: id }, { message: copy }, { user, session })));
            left.push(...(await this.children(tree, id)).reverse().map((child) => ({ id: child, under: copy })));
        }
        path.forEach((id, i) =>
            records.push(
                this.moveTo(
                    session,
                    user,
                    i === 0 ? null : /** @type {bigint} */ (copies.get(path[i - 1])),
                    /** @type {bigint} */ (copies.get(id)),
                )[0],
            ),
        );
        records.push({ kind: 'pointerMove', session, user, target: copies.get(end) });
        for (const { id, at } of /** @type {{ id: bigint, at: bigint | null }[]} */ (
            await this.store.chatQuery('sessionsIn', { tree })
        )) {
            if (id !== session && own.has(at))
                records.push({
                    kind: 'pointerMove',
                    session: id,
                    user,
                    target: copies.get(/** @type {bigint} */ (at)),
                });
        }
        await placing.finish();
        // Read before the commit: those in the recycle bin have no node id.
        const were = /** @type {string[]} */ (await this.externalIds([...own]));
        if (root !== null) records.push({ kind: 'binned', message: root, user, session, time });
        await this.store.commit(records);
        const are = /** @type {string[]} */ (
            await this.externalIds([...own].map((id) => /** @type {bigint} */ (copies.get(id))))
        );
        return { moved: Object.fromEntries(were.map((id, i) => [id, are[i]])), bookmarks };
    }

    /**
     * Undoes what a cut did besides putting messages in the recycle bin, which have to be back by then: what moved goes
     * back, and the copies go to the bin unless something follows them now.
     * @param {EditRequest & CutUndo} p
     * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
     */
    async undoCut({ tree, actor, moved, made }) {
        for (const each of moved) {
            const back = await this.putBack({ tree, actor, ...each });
            if (!back.ok) return back;
        }
        if (made === null) return { ok: true };
        const dropped = await this.edit({ tree, actor }, async () => {
            const [first, last] = await Promise.all([this.messageOf(tree, made.first), this.messageOf(tree, made.last)]);
            if (!first || !last) return { roots: [] };
            let id = first.id;
            while (id !== last.id) {
                const below = await this.children(tree, id);
                if (below.length !== 1) return { roots: [] };
                [id] = below;
            }
            return { roots: (await this.children(tree, id)).length === 0 ? [first.id] : [] };
        });
        return dropped.ok ? { ok: true } : dropped;
    }

    /**
     * `message` goes back under `under`, after `after` or as the first. If the session's line goes through it, it still does.
     * @param {EditRequest & CutUndo['moved'][number]} p
     */
    putBack(p) {
        return this.edit(p, async ({ user, session }) => {
            const [message, under, after] = await Promise.all([p.message, p.under, p.after].map(node => (node === null ? null : this.messageOf(p.tree, node))));
            if (!message || !under) return { ok: false, reason: 'unknown node' };
            if (message.parent === under.id) return { roots: [] };
            const above = await this.store.chatQuery('path', { tree: p.tree, at: under.id });
            if (above.includes(message.id)) return { ok: false, reason: 'not adjacent' };
            /** @type {object[]} */
            const records = [];
            const placing = new Placement(this, p.tree, { user, session }, records);
            const at = await placing.move(message.id, under.id);
            const hasPlace = p.after === null || after?.parent === under.id;
            if (at === message.id && hasPlace) {
                records.push({ kind: 'messagePlace', message: at, first: p.after === null, user, ...(after ? { after: after.id } : {}), ...(session === null ? {} : { session }) });
            }
            if (session !== null && (await this.currentPath(p.tree, session))?.includes(message.id)) records.push(this.moveTo(session, user, under.id, at)[0]);
            await placing.finish();
            return { roots: [], records };
        });
    }

    /**
     * @param {EditRequest & { first: string, last: string }} p
     */
    cutEverywhere(p) {
        return this.edit(p, async ({ user, session }) => {
            const range = await this.cutRange(p, { user, session });
            if ('ok' in range) return range;
            const { path, fi, li } = range;
            const before = fi > 0 ? path[fi - 1] : null;
            const actorPart = { user, ...(session === null ? {} : { session }) };
            /** @type {object[]} */
            const records = [];
            const placing = new Placement(this, p.tree, { user, session }, records);
            placing.deleting([path[fi]]);
            /** @type {{ message: bigint, under: bigint, after: bigint | null }[]} */
            const moved = [];
            let anchor = path[fi];
            for (let i = fi; i <= li; i++) {
                /** @type {bigint | null} */
                let after = null;
                for (const c of await this.children(p.tree, path[i])) {
                    const previous = after;
                    after = c;
                    if (i < li && c === path[i + 1]) continue;
                    moved.push({ message: c, under: path[i], after: previous });
                    if (await placing.move(c, before) !== c || before === null) continue;
                    records.push({ kind: 'messagePlace', message: c, after: anchor, first: false, ...actorPart });
                    anchor = c;
                }
            }
            if (li < path.length - 1) records.push(this.moveTo(/** @type {bigint} */ (session), user, before, path[li + 1])[0]);
            await placing.finish();
            return { roots: [path[fi]], records, moved: moved.filter(({ message }) => !placing.gone(message)) };
        });
    }

    /**
     * @param {EditRequest & { first: string, last: string }} p
     * @param {{ user: bigint, session: bigint | null }} who
     * @returns {Promise<{ path: bigint[], isAt: boolean, fi: number, li: number } | { ok: false, reason: string }>}
     */
    async cutRange(p, who) {
        if (who.session === null) throw new Error('cutRange requires a session');
        const [a, b] = await Promise.all([this.messageOf(p.tree, p.first), this.messageOf(p.tree, p.last)]);
        if (!a || !b) return { ok: false, reason: 'unknown node' };
        const shown = await this.shownPath(p.tree, who);
        const fi = shown ? shown.path.indexOf(a.id) : -1;
        const li = shown ? shown.path.indexOf(b.id) : -1;
        if (!shown || fi < 0 || li < fi) return { ok: false, reason: 'not on the path' };
        return { ...shown, fi, li };
    }

    /**
     * @param {any} s
     * @param {bigint} id
     * @param {bigint} tree
     * @param {bigint | null} parent
     * @param {bigint} user
     */
    async copyRecords(s, id, tree, parent, user) {
        const inAppend = ((s.flags >>> 8) & 3) === 0;
        /** @type {Record<string, unknown>} */
        const append = {
            kind: 'messageAppend',
            id,
            owner: tree,
            time: s.time,
            ...appendSpeaker(s.flags, s.speaker),
            user,
            text: '',
        };
        if (parent !== null) append.parent = parent;
        if (s.name !== null) append.name = s.name;
        const records = [append];
        for (const t of s.texts) {
            if (inAppend && t.field === TOP.mes) append.text = t.text;
            else records.push({ kind: 'textValue', message: id, field: t.field, text: t.text });
        }
        for (const v of s.values)
            if (v.field !== META.speaker && v.field !== META.described)
                records.push({ kind: 'jsonValue', message: id, field: v.field, json: v.json });
        for (const t of s.times) records.push({ kind: 'messageTime', message: id, field: t.field, delta: t.delta });
        if (s.itemized) {
            const it = await this.store.chatQuery('itemization', { message: s.id });
            if (it) records.push({ kind: 'itemization', message: id, raw: it.raw, data: it.data });
        }
        records.push(...(await this.heldRecords(s.id, id, user)));
        return records;
    }


    /**
     * @param {bigint} from
     * @param {bigint} to a new message
     * @param {bigint} user
     * @returns {Promise<object[]>} records that make `to` change what is held as `from` does
     */
    async heldRecords(from, to, user) {
        const changes = /** @type {any[]} */ (await this.store.chatQuery('activeChanges', { message: from }));
        return changes.map((c) => ({
            kind: 'stateChange',
            id: this.next.change++,
            message: to,
            time: c.time,
            author: c.author,
            key: c.key,
            user,
            ...(c.ref === null ? {} : { ref: c.ref }),
            ...(c.confidence === null ? {} : { confidence: c.confidence }),
            ...(c.value === null ? {} : { value: c.value }),
        }));
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.node_id
     * @param {string | null} p.name null: the first "Bookmark N" that no other bookmark of the history has
     * @param {number} [p.mode] `following`: goes along when a message is added at its place, the end of a line
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, bookmark: bigint, name: string } | { ok: false, reason: 'unknown node' }>}
     */
    createBookmark({ tree, node_id, name, mode = MODE.pinned, actor }) {
        return this.serialized(tree, async () => {
            const s = node_id === null ? null : await this.messageOf(tree, node_id);
            if (node_id !== null && !s) return { ok: false, reason: 'unknown node' };
            const records = [];
            const actorIds = await this.actorIds(actor, records);
            if (actorIds.session === null) throw new Error('createBookmark requires a session');
            let label = name ?? 'Bookmark 1';
            for (
                let i = 2;
                name === null && (await this.store.chatQuery('bookmarksNamed', { tree, name: label })).length;
                i++
            )
                label = `Bookmark ${i}`;
            const b = this.next.position++;
            const where = s === null ? { kind: 'positionRoot', tree, time: this.now() } : { kind: 'positionCreate', pointer: s.id };
            records.push({ id: b, mode, session: actorIds.session, user: actorIds.user, ...where });
            records.push({ kind: 'positionName', id: b, name: label });
            await this.store.commit(records);
            return { ok: true, bookmark: b, name: label };
        });
    }

    /**
     * Adds a line of messages from a history's start.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.name of a bookmark at its end; null: none
     * @param {{ contents: Record<string, any>[], selected: number, changes?: StateOp[] }[]} p.messages each with its
     *   alternatives in order, the index of the one the line goes on from, and what is held differently from there on
     * @param {Actor} p.actor
     * @returns {Promise<{ ok: true, made: boolean, bookmark: bigint | null, node_ids: string[] } | { ok: false, reason: string }>}
     *   `made`: false if the line and the bookmark were there already
     */
    async importLine({ tree, name, messages, actor }) {
        [name, messages] = wellFormed([name, messages]);
        const asStart = await this.startWriter(tree);
        const { ids, written } = await this.serialized(tree, async () => {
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
            let state = await this.stateMap(tree, null);
            for (const { contents, selected, changes = [] } of messages) {
                /** @type {bigint | null} */
                let pick = null;
                const held = new Map(state);
                const produced = producedChanges(changes, held);
                for (const [k, given] of contents.entries()) {
                    const content = await authoredContent(null, parent === null ? asStart(given) : given, null);
                    const under = parent;
                    const { id: sid } = await placing.add(under, await this.identityOf(content, produced), async () => {
                        // Lists go by this time, so it is when the message was sent, where that is known.
                        const time = sentAt(content.send_date, now) ?? now + written;
                        written++;
                        const id = await this.newMessageRecords(records, tree, under, content, {
                            time,
                            session: null,
                            user,
                            sendKey: null,
                        });
                        records.push(
                            ...this.changeRecords(produced, { message: id }, { user, session: null }, AUTHOR.user),
                        );
                        return id;
                    });
                    if (k === selected) pick = sid;
                }
                parent = /** @type {bigint} */ (pick);
                state = held;
                chosen.push(parent);
            }
            await placing.finish();
            if (records.length) await this.store.commit(records);
            return { ids: chosen, written };
        });
        const nodes = /** @type {string[]} */ (await this.externalIds(ids));
        if (name === null) return { ok: true, made: written > 0, bookmark: null, node_ids: nodes };
        const last = ids.at(-1) ?? null;
        const there = /** @type {bigint[]} */ (
            last === null ? [] : await this.store.chatQuery('bookmarksAt', { message: last })
        );
        const named = new Set(await this.store.chatQuery('bookmarksNamed', { tree, name }));
        const same = there.find((id) => named.has(id));
        if (same !== undefined) return { ok: true, made: written > 0, bookmark: same, node_ids: nodes };
        const made = await this.createBookmark({
            tree,
            node_id: nodes.at(-1) ?? null,
            name,
            mode: MODE.following,
            actor,
        });
        return made.ok ? { ok: true, made: true, bookmark: made.bookmark, node_ids: nodes } : made;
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
     * @param {number} [p.ifHash]
     * @returns {Promise<{ state: Record<string, unknown>, hash: number } | { unchanged: true } | null>} null: no such
     *   message there
     */
    async stateAt({ tree, at, ifHash }) {
        let message = null;
        if (at !== null) {
            [message] = await this.messageIds([at]);
            const s = message === null ? undefined : (await this.stored([message])).get(message);
            if (!s || s.owner !== tree) return null;
        }
        const state = await this.held(tree, message);
        const hash = jsonHash(state);
        return ifHash === hash ? { unchanged: true } : { state, hash };
    }

    /**
     * Changes what a point holds from there on. A lorebook link is given as `lorebookValue` makes it.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at null: the history's start, so for every line of it
     * @param {Record<string, unknown>} [p.set]
     * @param {string[]} [p.unset]
     * @param {Actor} p.actor
     * @param {number} [p.author]
     * @param {(held: Record<string, unknown>) => { set?: Record<string, unknown>, unset?: string[] }} [p.edit] extra
     *   changes computed from what the point holds at write time
     * @returns {Promise<{ ok: true } | { ok: false, reason: 'unknown message' }>}
     */
    hold({ tree, at, set = {}, unset = [], actor, author = AUTHOR.user, edit }) {
        return this.change({
            tree,
            at,
            actor,
            author,
            change: (held) => {
                const edited = edit?.(Object.fromEntries([...held].map(([key, text]) => [key, heldValue(text)])));
                return [
                    ...Object.entries({ ...set, ...edited?.set }).map(([key, value]) => ({ key, value })),
                    ...[...unset, ...(edited?.unset ?? [])].map((key) => ({ key })),
                ];
            },
        });
    }

    /**
     * Changes what a point holds from there on, and how a message is described.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {ChangeHeld} p.change
     * @param {string} [p.described] as in `META.described`, for a message; default: as it is
     * @param {Actor} p.actor
     * @param {number} [p.author]
     * @returns {Promise<{ ok: true } | { ok: false, reason: 'unknown message' }>}
     */
    change({ tree, at, change, described, actor, author = AUTHOR.user }) {
        return this.serialized(tree, async () => {
            const message = at === null ? null : (await this.messageOf(tree, at))?.id;
            if (message === undefined) return { ok: false, reason: 'unknown message' };
            const state = await this.stateMap(tree, message);
            const changes = producedChanges(await change(new Map(state)), state);
            const describing =
                described === undefined || message === null
                    ? []
                    : [{ kind: 'jsonValue', message, field: META.described, json: described }];
            await this.commitChanges({ tree, message, changes, actor, author, records: describing });
            return { ok: true };
        });
    }

    /**
     * For callers serialized on the tree.
     * @param {{ tree: bigint, message: bigint | null, changes: ProducedChange[], actor: Actor, author: number, records: object[] }} p
     *   `records`: written with them
     */
    async commitChanges({ tree, message, changes, actor, author, records }) {
        if (!changes.length && !records.length) return;
        /** @type {object[]} */
        const keys = [];
        const who = await this.actorIds(actor, keys);
        await this.store.commit([
            ...keys,
            ...this.changeRecords(changes, message === null ? { tree } : { message }, who, author),
            ...records,
        ]);
    }

    /**
     * A history whose start holds exactly this and that nothing describes: the last used one, else a new one.
     * @param {Start} start
     * @returns {Promise<{ tree: bigint, made: boolean }>}
     */
    start(start) {
        return this.serialized(STARTS, () => this.startNow(start));
    }

    /**
     * `start`, and puts the actor's tab there.
     * @param {Start} start
     * @returns {Promise<bigint>} the history
     */
    begin(start) {
        return this.serialized(STARTS, async () => {
            const { tree } = await this.startNow(start);
            await this.goTo({ tree, node_id: null, actor: start.actor });
            return tree;
        });
    }

    /**
     * `start` for callers in the lane of `STARTS`. It is one for all starts, so that two tabs that begin the same at once
     * get the same history.
     * @param {Start} start
     * @returns {Promise<{ tree: bigint, made: boolean }>}
     */
    async startNow({ people, set = {}, actor }) {
        const state = [
            ...startOf(people),
            ...Object.entries(set)
                .filter(([, value]) => value !== undefined)
                .map(([key, value]) => ({ key, value: heldText(value) })),
        ];
        const [found] = /** @type {bigint[]} */ (await this.store.chatQuery('matchingStarts', { state }));
        return found === undefined
            ? { tree: await this.makeStart(state, actor), made: true }
            : { tree: found, made: false };
    }

    /**
     * @param {{ key: string, value: string }[]} state as stored, the latest change last
     * @param {Actor} actor
     * @param {(tree: bigint) => object[]} [describing] records that describe it
     * @returns {Promise<bigint>} a new history that starts with it
     */
    async makeStart(state, actor, describing = () => []) {
        const tree = this.people.newId();
        /** @type {object[]} */
        const records = [];
        const who = await this.actorIds(actor, records);
        await this.store.commit([
            ...records,
            { kind: 'entityCreate', entity: tree, type: TYPE.history, key: String(tree), added: this.now() },
            ...this.changeRecords(
                state.map(({ key, value }) => ({ key, json: value })),
                { tree },
                who,
                AUTHOR.user,
            ),
            ...describing(tree),
        ]);
        return tree;
    }

    /**
     * Erases a history if nobody wrote in it, no tab is there and nothing describes it.
     * @param {bigint} tree
     * @returns {Promise<void>}
     */
    eraseUnused(tree) {
        return this.serialized(STARTS, () => this.serialized(tree, async () => {
            if (await this.store.chatQuery('unused', { tree })) await this.store.commit([{ kind: 'entityDelete', entity: tree }]);
        }));
    }

    /**
     * @param {bigint} tree
     * @param {bigint | null} at
     * @returns {Promise<Record<string, unknown>>} everything the point holds, by key
     */
    async held(tree, at) {
        return Object.fromEntries([...await this.stateMap(tree, at)].map(([key, text]) => [key, heldValue(text)]));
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
        return this.serialized(s.owner, () => this.serialized(ITEMIZATIONS, async () => {
            const { stored: [stored], records } = await withSettingsApart({ store: this.store, newId: () => this.people.newId() }, [entry]);
            const data = await packed(stored);
            const now = await this.store.chatQuery('itemization', { message: id });
            if (now && Buffer.compare(Buffer.from(now.data), data) === 0) return 'unchanged';
            if (!(await this.stored([s.id])).has(s.id)) return 'no-message';
            await this.store.commit([...records, { kind: 'itemization', message: id, raw: Boolean(entry.rawPrompt), data }]);
            return 'written';
        }));
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {Record<string, unknown>[]} p.entries
     * @returns {Promise<{ stored: number, unchanged: number, unmatched: { entry: number, mesId: unknown, why: string }[] } | null>}
     */
    importItemizations({ tree, at, entries }) {
        return this.serialized(tree, () => this.serialized(ITEMIZATIONS, async () => {
            const ids = await this.pathIds(tree, at);
            if (!ids) return null;
            const stored = await this.stored(ids);
            const { stored: apart, records } = await withSettingsApart({ store: this.store, newId: () => this.people.newId() }, entries);
            const result = { stored: 0, unchanged: 0, unmatched: /** @type {{ entry: number, mesId: unknown, why: string }[]} */ ([]) };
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
                const data = await packed(apart[i]);
                if (s.itemized) {
                    const now = await this.store.chatQuery('itemization', { message: s.id });
                    if (now && Buffer.compare(Buffer.from(now.data), data) === 0) result.unchanged++;
                    else leave('the message has another itemization already');
                    continue;
                }
                records.push({ kind: 'itemization', message: s.id, raw: Boolean(entry.rawPrompt), data });
                result.stored++;
            }
            if (result.stored) await this.store.commit(records);
            return result;
        }));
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
            entry: await withSettings(this.store, JSON.parse((await zstdDecompress(found.data)).toString('utf8'))),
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
            if (page.ids.length) await this.store.commit(page.ids.map(message => ({ kind: 'itemization', message, raw: false })));
            removed += page.ids.length;
            if (!page.more) break;
            await new Promise(resolve => setTimeout(resolve, pause));
        }
        await this.serialized(ITEMIZATIONS, async () => {
            if ((await this.store.chatQuery('itemized', { limit: 1 })).ids.length === 0) await deleteSettings(this.store);
        });
        return removed;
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
     * @param {string | undefined} session
     */
    async sessionId(session) {
        if (session === undefined) return null;
        const [sid] = await this.store.chatQuery('ids', { space: SPACE.session, keys: [session] });
        return sid;
    }

    /**
     * The first message of a line that isn't a greeting offered at the start, which many lines have that share nothing
     * else. Lines through it count as the same one.
     * @param {bigint} tree
     * @param {bigint} at
     * @returns {Promise<bigint>} the greeting where nothing else was written
     */
    async lineFirst(tree, at) {
        const [first, second] = /** @type {bigint[]} */ (await this.store.chatQuery('path', { tree, at }));
        if (second === undefined) return first;
        const [message] = await this.decoded([(await this.stored([first])).get(first)], { shown: true });
        return openingGroup(message) === 0n ? first : second;
    }

    /**
     * A page of a list of ends (engine/src/store/ends.rs), latest first: those that split off at the same state are one
     * row, the latest of them.
     * @param {object} p
     * @param {EndsOf} [p.of] default: all there are
     * @param {string | null} [p.before] previous page's `next`
     * @param {number} p.limit
     * @returns {Promise<{ rows: ListRow[], next: string | null }>}
     */
    async ends({ of = {}, before = null, limit }) {
        return this.pageOf(
            await this.store.chatQuery('ends', {
                ...of,
                limit: limit + 1,
                ...(before === null ? {} : { before: cursorOf(before) }),
            }),
            limit,
        );
    }

    /**
     * The ends behind a row of `ends`, latest first, the one shown included.
     * @param {object} p
     * @param {string} p.group `ListRow.group`
     * @param {bigint} [p.character] only those they are or were in
     * @param {string | null} [p.before] previous page's `next`
     * @param {number} p.limit
     * @returns {Promise<{ rows: ListRow[], next: string | null }>}
     */
    async endGroup({ group, character, before = null, limit }) {
        const [tree, split] = group.split(':').map(BigInt);
        const members = /** @type {any[]} */ (
            await this.store.chatQuery('endGroup', {
                tree,
                ...(split === undefined ? {} : { split }),
                ...(character === undefined ? {} : { character }),
                limit: limit + 1,
                ...(before === null ? {} : { before: cursorOf(before) }),
            })
        );
        return this.pageOf(
            members.map((member) => ({ ...member, tree, split: split ?? null, count: 1 })),
            limit,
        );
    }

    /**
     * @param {EngineRow[]} read up to one more than `limit`
     * @param {number} limit
     */
    async pageOf(read, limit) {
        const page = read.slice(0, limit);
        return {
            rows: await this.listRows(page),
            next: read.length > limit ? listCursor(page[page.length - 1].cursor) : null,
        };
    }

    /**
     * @param {EngineRow[]} read
     * @returns {Promise<ListRow[]>}
     */
    async listRows(read) {
        const ids = [...new Set(read.flatMap((row) => row.bookmarks))];
        const names = new Map(
            (ids.length ? await this.store.chatQuery('bookmarks', { ids }) : [])
                .filter(Boolean)
                .map((/** @type {any} */ b) => [b.id, b.name]),
        );
        const messages = await this.historyMessages(
            read.flatMap((row) => [row.message, row.split]).filter((id) => id !== null),
        );
        const countAt = (/** @type {bigint} */ tree, /** @type {bigint | null} */ at) =>
            this.store.chatQuery('messageCount', { tree, ...(at === null ? {} : { at }) });
        const there = read.filter((row) => row.message === null || messages.has(row.message));
        return Promise.all(
            there.map(async ({ tree, message, split, count, time, played, cursor, bookmarks }) => {
                const counted = await countAt(tree, message);
                const isGroup = count > 1;
                return {
                    tree,
                    message: message === null ? null : (messages.get(message) ?? null),
                    split: !isGroup ? null : {
                        node_id: split === null ? null : (messages.get(split)?.node_id ?? null),
                        number: split === null ? null : (await countAt(tree, split)).count - 1,
                    },
                    others: Math.max(0, count - 1),
                    group: split === null ? String(tree) : `${tree}:${split}`,
                    bookmarks: bookmarks.map((id) => ({ id: String(id), name: names.get(id) ?? '' })),
                    position: listCursor(cursor),
                    message_count: counted.count,
                    count_estimate: counted.estimate,
                    time,
                    played,
                };
            }),
        );
    }

    /**
     * Ends, or bookmarks, of a history whose text or bookmark's name has `search`; all of them if that is empty.
     * @param {object} p
     * @param {bigint} p.tree
     * @param {bigint} [p.through] only of lines that begin with this message
     * @param {string} [p.search]
     * @param {string} [p.after] `position` of the row to continue after
     * @param {number} p.limit
     * @param {string} [p.scanCursor]
     * @param {number} [p.scanBytes]
     * @param {boolean} [p.bookmarksOnly]
     */
    async searchEnds({ tree, through, search = '', after, limit, scanCursor, scanBytes, bookmarksOnly = false }) {
        if (scanCursor !== undefined && !/^m\d+$/.test(scanCursor)) throw new Error('invalid scan cursor');
        const page = await this.store.chatSearchList({
            tree,
            clauses: searchClauses(search),
            limit,
            bookmarksOnly,
            ...(through === undefined ? {} : { through }),
            ...(after === undefined ? {} : { after: cursorOf(after) }),
            ...(search.trim() ? { scan: true } : {}),
            ...(scanCursor === undefined ? {} : { scanBelow: BigInt(scanCursor.slice(1)) }),
            ...(scanBytes === undefined ? {} : { scanBytes }),
        });
        return {
            rows: await this.foundRows(tree, [...page.hits, ...page.scanned]),
            more: page.more,
            exact: page.exact && page.scan === undefined,
            ...(page.next === undefined ? {} : { next: listCursor(page.next) }),
            ...(page.scan === undefined ? {} : { scanCursor: `m${page.scan}` }),
        };
    }

    /**
     * @param {bigint} tree
     * @param {any[]} found rows of `chatSearchList`
     */
    async foundRows(tree, found) {
        const at = found.flatMap((row) => (row.time === undefined && row.message !== null ? [row.message] : []));
        const stored = await this.stored(at);
        return this.listRows(
            found.map((row) => ({
                tree,
                split: null,
                count: 1,
                played: false,
                time: stored.get(row.message)?.time ?? null,
                ...row,
            })),
        );
    }

    /**
     * @param {{ tree: bigint, at: bigint | null }[]} points
     * @returns {Promise<ListRow[]>} in their order, without messages that are gone
     */
    async rowsAt(points) {
        const stored = await this.stored(points.flatMap(({ at }) => at ?? []));
        const marks = await Promise.all(
            points.map(({ tree, at }) => this.store.chatQuery('bookmarksAt', at === null ? { tree } : { message: at })),
        );
        return this.listRows(
            points.map(({ tree, at }, i) => ({
                tree,
                message: at,
                split: null,
                count: 1,
                time: (at !== null && stored.get(at)?.time) || null,
                played: false,
                cursor: [],
                bookmarks: marks[i],
            })),
        );
    }

    /**
     * `searchEnds` in every history, the last used first, by whole words only.
     * @param {object} p
     * @param {string} p.search
     * @param {string} [p.after] previous page's `next`
     * @param {number} p.limit about how many
     * @param {bigint} [p.character] only what they are or were in
     * @param {boolean} [p.bookmarksOnly]
     * @returns {Promise<{ rows: ListRow[], next: string | null }>} a page can be empty and have a next one
     */
    async searchAll({ search, after, limit, character, bookmarksOnly = false }) {
        const clauses = searchClauses(search);
        const [place, within] = after === undefined ? [] : after.split('/');
        /** @type {ListRow[]} */
        const rows = [];
        const isWanted = async (/** @type {{ message: bigint | null }} */ { message: at }, /** @type {bigint} */ tree) => {
            if (character === undefined) return true;
            const { characters } = await this.store.chatQuery('who', { tree, ...(at === null ? {} : { at }) });
            return characters.some((/** @type {{ character: bigint }} */ each) => each.character === character);
        };
        const searchIn = async (/** @type {bigint} */ tree, /** @type {bigint[] | null} */ from) => {
            const page = await this.store.chatSearchList({
                tree,
                clauses,
                limit,
                bookmarksOnly,
                ...(from === null ? {} : { after: from }),
            });
            const wanted = await Promise.all(page.hits.map((/** @type {any} */ hit) => isWanted(hit, tree)));
            rows.push(...(await this.foundRows(tree, page.hits.filter((/** @type {any} */ _, /** @type {number} */ i) => wanted[i]))));
            return page.more ? listCursor(page.next) : null;
        };
        const reached = place === undefined ? null : cursorOf(place);
        if (reached !== null && within) {
            const next = await searchIn(reached[1], cursorOf(within));
            if (next !== null) return { rows, next: `${place}/${next}` };
        }
        // A character's list can't say which row of a history is its first one there, so it is read from its beginning.
        /** @type {Set<bigint>} */
        const seen = new Set();
        const isFirst = async (/** @type {EngineRow} */ { tree, cursor }) => {
            if (character !== undefined) {
                if (seen.has(tree)) return false;
                seen.add(tree);
                return reached === null || isAfter(cursor, reached);
            }
            const [latest] = await this.store.chatQuery('ends', { tree, limit: 1 });
            return listCursor(latest?.cursor ?? []) === listCursor(cursor);
        };
        let before = character === undefined ? reached : null;
        for (let searched = 0; searched < SEARCHED_AT_ONCE && rows.length < limit;) {
            const page = /** @type {EngineRow[]} */ (
                await this.store.chatQuery('ends', {
                    limit: 64,
                    ...(character === undefined ? {} : { character }),
                    ...(before === null ? {} : { before }),
                })
            );
            for (const row of page) {
                const { tree, cursor } = row;
                before = cursor;
                if (!(await isFirst(row))) continue;
                searched++;
                const next = await searchIn(tree, null);
                if (next !== null) return { rows, next: `${listCursor(cursor)}/${next}` };
                if (rows.length >= limit) break;
            }
            if (!page.length) return { rows, next: null };
        }
        return { rows, next: before === null ? null : listCursor(before) };
    }

    /**
     * Deletes the part of the line unique to tip `node_id`: from just below its split point down to the tip.
     * @param {EditRequest & { node_id: string }} p
     */
    deleteLine(p) {
        return this.edit(p, async () => {
            const s = await this.messageOf(p.tree, p.node_id);
            return s
                ? { roots: [await this.store.chatQuery('lineStart', { at: s.id })] }
                : { ok: false, reason: 'unknown node' };
        });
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
     * @param {{ name?: string, mode?: number, delete?: true }} p.change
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
                    name = change.name;
                    records.push({ kind: 'positionName', id: b.id, name });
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
                const went = await this.goToNow({ tree, node_id: to.node_id, actor, passesOver: true });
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
        await this.goToNow({ tree, node_id: nodeId, actor, passesOver: true });
        return { ok: true, node_id: nodeId };
    }

    /**
     * @param {object} p
     * @param {bigint} p.tree
     * @param {string | null} p.at
     * @param {'none' | 'last' | 'all'} [p.damaged] which messages may be damaged (`damaged: true`, without content); any
     *   other throws a `DamagedRefusal`
     * @returns {Promise<{ messages: Record<string, any>[], metadata: Record<string, unknown>, node_id: string | null } | null>}
     *   `metadata`: what the point holds, as `held` gives it; null: no such message
     */
    async load({ tree, at, damaged = 'none' }) {
        const end = at === null ? null : await this.messageOf(tree, at);
        if (at !== null && end === null) return null;
        const ids = end === null ? [] : await this.store.chatQuery('path', { tree, at: end.id });
        const { messages } = await this.sent(tree, ids, { damaged });
        return { messages, metadata: await this.held(tree, end?.id ?? null), node_id: end === null ? null : this.externalId(end) };
    }

    /**
     * The messages of the line that ends at `at`, last first, read a few at a time. A damaged one is given as
     * `damagedMessage`.
     * @param {{ tree: bigint, at: string }} p
     * @returns {AsyncGenerator<Record<string, any>, void, void>}
     */
    async* lineUp({ tree, at }) {
        const ids = await this.pathIds(tree, at) ?? [];
        for (let end = ids.length, size = 4; end > 0; end -= size, size = Math.min(size * 2, 64)) {
            const read = ids.slice(Math.max(0, end - size), end);
            const all = await this.stored(read);
            const piece = read.map(id => all.get(id));
            const messages = await this.decoded(piece, { shown: true });
            for (let i = piece.length - 1; i >= 0; i--) yield { ...messages[i], node_id: this.externalId(piece[i]) };
        }
    }

    /**
     * Page form of a line's messages: id, sibling position, bookmarks at each (`extra.bookmarks`, the newest last; their
     * names also as `extra.branches`), and the itemized-prompt flag.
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
                msg.extra.bookmarks = s.branches.filter(b => labels.has(b)).map(b => ({ id: String(b), name: labels.get(b) }));
            }
            if (s.itemized) msg.extra = { ...(msg.extra && typeof msg.extra === 'object' ? msg.extra : {}), [ITEMIZED_PROMPT_FLAG]: true };
            messages.push(msg);
        }
        return { messages, all };
    }
}

/** Histories `searchAll` searches for one page. */
const SEARCHED_AT_ONCE = 500;

const listCursor = (/** @type {bigint[]} */ key) => key.join(':');

/**
 * Whether row `key` comes after row `other` in a list.
 * @param {bigint[]} key
 * @param {bigint[]} other
 */
const isAfter = (key, other) => {
    const at = key.findIndex((part, i) => part !== other[i]);
    return at >= 0 && key[at] < other[at];
};

/**
 * @param {string} text from `listCursor`
 * @returns {bigint[]}
 */
function cursorOf(text) {
    if (!/^\d+(:\d+){1,2}$/.test(text)) throw new Error('invalid cursor');
    return text.split(':').map(BigInt);
}
