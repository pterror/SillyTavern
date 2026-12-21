import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

import { tagEntityTypeOf } from './group-id.js';
import { FIELD, NAME_STYLE_FIELD, TAG_KEY_PREFIX, TAG_ORDER_FIELD, TAG_USES_FIELD, TYPE } from './library-codes.js';
import { TAG_COLOR_FIELDS, tagNameStyleForWrite, withoutTagColors } from './tag-name-styles.js';
import { DEFAULT_TAG_NAMES, moveImportedSettingsFile, readSettingsTagsSource } from './settings-tags-source.js';
import { legacySettingsPath, settingsDirPath } from './settings-store.js';
import { compareNameKeys, tagDerivedColumns, valuesAfter, valuesBefore } from './tag-order.js';
import { contentHashOf, normalizeTagIds, tagNameKey } from '../public/scripts/hash-utils.js';

export const TAG_SORTS = Object.freeze({ alphabetical: 0, by_entries: 1, manual: 2 });

const FREE_NAME_TRIES = 20000;
const FREE_NAME_BATCH = 100;
const BACKUP_BATCH = 1000;
const WORK_CAP = 20000;
const MOVE_WINDOW = 16;
const PASS_BATCH = 1000;
const PASS_PAUSE_MS = 10;
const PHASE = Object.freeze({ walk: 0, sweep: 1, drain: 2 });
const CARD_TAGS_EXCLUDED = new Set(['ROOT', 'TAVERN']);
const CARD_TAGS_MAX = 50;

const IMPORT_BATCH = 500;
const IMPORT_PAUSE_MS = 10;
export const TAG_META = Object.freeze({ settingsImported: 'settings_tags_migrated', seedPending: 'tags_seed_pending', cardTagsAdopted: 'card_tags_adopted' });
export const TAG_REORDER_MODES = Object.freeze(['alphabetical', 'by_entries']);

/**
 * `thing` is the tag's entity id (its name style is keyed by it); derived, never stored. Upstream's `color`/`color2`
 * are omitted: the name style holds them.
 * @param {import('./library-engine.js').StoredEntity} entity
 * @returns {Record<string, unknown>}
 */
export function tagDefinition(entity) {
    /** @type {Record<string, unknown>} */
    const tag = { id: entity.key };
    const set = (/** @type {string} */ key, /** @type {unknown} */ value) => Object.defineProperty(tag, key, { value, enumerable: true, writable: true, configurable: true });
    for (const v of entity.values) {
        const value = () => (v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));
        if (v.field === FIELD.name) set('name', value());
        else if (v.field === FIELD.folder_type) set('folder_type', value());
        else if (typeof v.field === 'string' && v.field.startsWith(TAG_KEY_PREFIX) && !TAG_COLOR_FIELDS.includes(v.field)) set(v.field.slice(TAG_KEY_PREFIX.length), value());
    }
    set('thing', String(entity.id));
    return tag;
}

/**
 * @typedef {{ id: bigint, state: 'live' | 'undefined' | 'deleted', into?: string }} TagStatus
 * @typedef {{ id: string, reason: string }} TagRejection
 */

/**
 * @typedef {{ seq: number, tag: bigint, after: boolean, anchor?: bigint, value?: string }} Queued
 * @typedef {{ value: number | null } | { anchor: string, g: -1 | 1, i: number, valued?: number | null }} QueuedPosition
 * @typedef {{ tagId: string, tagName: string | null, anchorId: string | null, anchorName: string | null, rejectedId: string, reason: string }} TagMoveFailed
 * @typedef {{ id: bigint, key: string, name: unknown, order: number | null, raw: unknown, hasRaw: boolean }} OrderInfo
 */

/**
 * @param {number} seq
 * @param {bigint} tag
 * @param {{ after?: boolean, anchor?: bigint, value?: unknown }} entry
 */
function queueRecord(seq, tag, { after = false, anchor, value }) {
    return {
        kind: 'tagQueue',
        seq,
        tag,
        after,
        ...(anchor === undefined ? {} : { anchor }),
        ...(anchor === undefined ? { value: JSON.stringify(value) } : {}),
    };
}

/**
 * @param {Queued[]} entries
 * @param {Set<string>} live
 * @returns {Map<string, QueuedPosition>}
 */
export function foldQueue(entries, live) {
    /** @type {Map<string, QueuedPosition>} */
    const queuedPositions = new Map();
    /** @type {Map<string, Set<string>>} */
    const gaps = new Map();
    const leave = (/** @type {string} */ t) => {
        const p = queuedPositions.get(t);
        if (p && 'anchor' in p) gaps.get(`${p.anchor}:${p.g}`)?.delete(t);
        queuedPositions.delete(t);
    };
    const enter = (/** @type {string} */ t, /** @type {QueuedPosition} */ p) => {
        queuedPositions.set(t, p);
        if (!('anchor' in p)) return;
        const k = `${p.anchor}:${p.g}`;
        if (!gaps.has(k)) gaps.set(k, new Set());
        gaps.get(k)?.add(t);
    };
    const members = (/** @type {string} */ anchor, /** @type {number} */ g) => [...(gaps.get(`${anchor}:${g}`) ?? [])];
    for (const e of entries) {
        const t = String(e.tag);
        if (!live.has(t)) continue;
        if (e.anchor === undefined) {
            leave(t);
            enter(t, { value: tagDerivedColumns({ sort_order: JSON.parse(/** @type {string} */ (e.value)) }).sortOrder });
            continue;
        }
        const a = String(e.anchor);
        if (t === a || !live.has(a)) continue;
        leave(t);
        const g = e.after ? 1 : -1;
        const ap = queuedPositions.get(a);
        if (ap && 'anchor' in ap) {
            enter(t, { anchor: ap.anchor, g: ap.g, i: besideInGap(queuedPositions, members(ap.anchor, ap.g), a, g), ...('valued' in ap ? { valued: ap.valued } : {}) });
            continue;
        }
        const is = members(a, g).map(m => /** @type {{ i: number }} */ (queuedPositions.get(m)).i);
        const i = is.length === 0 ? 0 : g === -1 ? Math.max(...is) + 1 : Math.min(...is) - 1;
        enter(t, { anchor: a, g, i, ...(ap ? { valued: /** @type {{ value: number | null }} */ (ap).value } : {}) });
    }
    return queuedPositions;
}

/**
 * @param {Map<string, QueuedPosition>} queuedPositions
 * @param {string[]} gap
 * @param {string} at
 * @param {-1 | 1} g
 */
function besideInGap(queuedPositions, gap, at, g) {
    const iOf = (/** @type {string} */ t) => /** @type {{ i: number }} */ (queuedPositions.get(t)).i;
    const read = () => {
        const here = iOf(at);
        const beyond = gap.map(iOf).filter(i => (g === 1 ? i > here : i < here));
        return { here, next: beyond.length === 0 ? null : g === 1 ? Math.min(...beyond) : Math.max(...beyond) };
    };
    let { here, next } = read();
    if (next === null) return here + g;
    let key = (here + next) / 2;
    if (key === here || key === next) {
        [...gap].sort((x, y) => iOf(x) - iOf(y)).forEach((t, n) => {
            /** @type {{ i: number }} */ (queuedPositions.get(t)).i = n + 1;
        });
        ({ here, next } = read());
        key = next === null ? here + g : (here + next) / 2;
    }
    return key;
}

/** @typedef {{ pos: Buffer, g: number, i: number }} OverlayKey */

/**
 * @param {OverlayKey} a
 * @param {OverlayKey} b
 */
function compareKeys(a, b) {
    return Buffer.compare(a.pos, b.pos) || a.g - b.g || a.i - b.i;
}

/** @typedef {OverlayKey & { base: number, due: string | null }} OverlayCursor */

/** @param {OverlayCursor} c */
function encodeCursor(c) {
    return Buffer.from(JSON.stringify(['o', c.base, c.pos.toString('base64url'), c.g, c.i, c.due]), 'utf8').toString('base64url');
}

/**
 * @param {string} cursor
 * @returns {OverlayCursor | { plain: Buffer } | null}
 */
function decodeCursor(cursor) {
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.length === 0) return null;
    if (bytes[0] !== 0x5b) return { plain: bytes };
    try {
        const [tag, base, pos, g, i, due] = JSON.parse(bytes.toString('utf8'));
        const ok = tag === 'o' && Number.isSafeInteger(base) && typeof pos === 'string' && [-1, 0, 1].includes(g)
            && typeof i === 'number' && Number.isFinite(i) && (due === null || typeof due === 'string');
        return ok ? { base, pos: Buffer.from(pos, 'base64url'), g, i, due } : null;
    } catch {
        return null;
    }
}

/** @param {OrderInfo} info */
function label(info) {
    return `${info.key} (${typeof info.name === 'string' ? info.name : JSON.stringify(info.name)})`;
}

const delay = (/** @type {number} */ ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Whether a use of tag `definition` that isn't switched on its character is public.
 * @param {Record<string, unknown>} definition
 */
export const isPublicByDefault = definition => definition.personal !== true;

/**
 * @param {{ values: { field: number | string, json?: string }[] } | null | undefined} entity a character
 * @returns {Record<string, boolean>}
 */
function usesOf(entity) {
    const json = entity?.values.find(v => v.field === TAG_USES_FIELD)?.json;
    const stored = json === undefined ? null : JSON.parse(json);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter(([, v]) => typeof v === 'boolean'));
}

/**
 * @param {{ values: { field: number | string, json?: string }[] } | null | undefined} entity a character
 * @returns {string[]}
 */
function orderOf(entity) {
    const json = entity?.values.find(v => v.field === TAG_ORDER_FIELD)?.json;
    const stored = json === undefined ? null : JSON.parse(json);
    return Array.isArray(stored) ? stored.filter(k => typeof k === 'string') : [];
}

/**
 * @typedef {{ uses: Record<string, boolean>, order: string[] }} TagState
 */

/**
 * @param {{ id: bigint }} entity a character
 * @param {TagState} state
 */
function stateRecords(entity, { uses, order }) {
    return [
        Object.keys(uses).length === 0
            ? { kind: 'valueDelete', entity: entity.id, field: TAG_USES_FIELD }
            : { kind: 'jsonValue', entity: entity.id, field: TAG_USES_FIELD, json: JSON.stringify(uses) },
        order.length === 0
            ? { kind: 'valueDelete', entity: entity.id, field: TAG_ORDER_FIELD }
            : { kind: 'jsonValue', entity: entity.id, field: TAG_ORDER_FIELD, json: JSON.stringify(order) },
    ];
}

/** @param {TagState} a @param {TagState} b */
const sameState = (a, b) => JSON.stringify(a.order) === JSON.stringify(b.order)
    && JSON.stringify(Object.entries(a.uses).sort()) === JSON.stringify(Object.entries(b.uses).sort());

export class LibraryTags extends EventEmitter {
    /**
     * @param {import('./library-engine.js').LibraryEngine} lib
     */
    constructor(lib) {
        super();
        this.lib = lib;
        this.store = lib.store;
        /** @type {Promise<void> | null} */
        this.passRun = null;
        this.passRequested = false;
        this.passStopped = false;
        this.passBatch = PASS_BATCH;
    }

    /**
     * @template T
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    lane(write) {
        return this.lib.serialized(TYPE.tag, '', write);
    }

    /**
     * @param {string[]} keys
     * @returns {Promise<(TagStatus | null)[]>}
     */
    status(keys) {
        return keys.length > 0 ? this.store.tagStatus(keys) : Promise.resolve([]);
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<(Record<string, unknown> | null)[]>}
     */
    async definitions(ids) {
        return (await this.lib.entities(ids)).map(e => (e && e.type === TYPE.tag ? tagDefinition(e) : null));
    }

    async nextOrder() {
        return Math.max(0, (await this.store.tagMaxOrder()) ?? 0) + 1;
    }

    /**
     * @param {string} base
     */
    async freeName(base) {
        if ((await this.store.tagByNames([base]))[0] === null) return base;
        for (let n = 1; n <= FREE_NAME_TRIES; n += FREE_NAME_BATCH) {
            const names = Array.from({ length: Math.min(FREE_NAME_BATCH, FREE_NAME_TRIES - n + 1) }, (_, i) => `${base} #${n + i}`);
            const found = await this.store.tagByNames(names);
            const free = found.findIndex((/** @type {bigint | null} */ t) => t === null);
            if (free !== -1) return names[free];
        }
        return `${base} #${crypto.randomUUID()}`;
    }

    /**
     * @param {unknown} rawTag
     * @param {{ freeName?: boolean }} [options]
     * @returns {Promise<{ rejected: TagRejection[], tag?: Record<string, unknown> } | null>}
     */
    create(rawTag, { freeName = false } = {}) {
        const given = /** @type {Record<string, unknown> | null} */ (rawTag);
        if (!given || typeof given !== 'object' || typeof given.id !== 'string' || !given.id) return Promise.resolve(null);
        const id = given.id;
        return this.lane(async () => {
            const [status] = await this.status([id]);
            if (status?.state === 'deleted') return { rejected: [{ id, reason: 'deleted' }] };
            if (status?.state === 'live') return { rejected: [{ id, reason: 'exists' }] };
            const tag = { ...given };
            if (freeName) tag.name = await this.freeName(typeof given.name === 'string' ? given.name : '');
            const assignOrder = !Object.hasOwn(tag, 'sort_order');
            if (assignOrder) tag.sort_order = await this.nextOrder();
            const seq = !assignOrder && !(await this.settled()) ? await this.nextSeq() : null;
            const written = await this.lib.writeTag(/** @type {any} */ (tag), seq === null ? {} : { extra: id => [queueRecord(seq, id, { value: tag.sort_order })] });
            const [stored] = await this.definitions([written]);
            return { rejected: [], tag: stored ?? tag };
        });
    }

    /**
     * The tag names card `card` states, as they are brought in: trimmed, ROOT and TAVERN left out, one per name key,
     * at most `CARD_TAGS_MAX`.
     * @param {any} card
     * @returns {string[]}
     */
    static cardTagNames(card) {
        const raw = Array.isArray(card?.data?.tags) ? card.data.tags : Array.isArray(card?.tags) ? card.tags : [];
        const names = raw.filter((/** @type {unknown} */ t) => typeof t === 'string').map((/** @type {string} */ t) => t.trim())
            .filter((/** @type {string} */ t) => t.length > 0 && !CARD_TAGS_EXCLUDED.has(t)).slice(0, CARD_TAGS_MAX);
        /** @type {Map<string, string>} */
        const byKey = new Map();
        for (const name of names) if (!byKey.has(tagNameKey(name))) byKey.set(tagNameKey(name), name);
        return [...byKey.values()];
    }

    /**
     * Brings the tags card `avatar` states in as uses of that character, creating missing tags. Each use it adds is
     * public, the card having stated it; one the character already had keeps what it was.
     * @param {string} avatar
     * @returns {Promise<{ tagIds: string[], tagDefinitions: Record<string, unknown>[], added: number }>}
     */
    async seedCardTags(avatar) {
        const [card] = /** @type {any[]} */ (await this.lib.cards([avatar]));
        const names = card ? LibraryTags.cardTagNames(card) : [];
        if (names.length === 0) return { tagIds: [], tagDefinitions: [], added: 0 };
        const had = new Set((await this.tagIdsFor([avatar]))[avatar] ?? []);
        /** @type {Record<string, unknown>[]} */
        const definitions = [];
        for (const name of names) {
            const [found] = await this.findByNames([name]);
            if (found.tag) {
                definitions.push(found.tag);
                continue;
            }
            const made = await this.create({ id: crypto.randomUUID(), name, create_date: Date.now() });
            if (made?.tag) definitions.push(made.tag);
        }
        let added = 0;
        for (const t of definitions) {
            const id = /** @type {string} */ (t.id);
            if (had.has(id)) continue;
            await this.assign(avatar, id);
            added++;
            if (!isPublicByDefault(t)) await this.setUse(avatar, id, true);
        }
        return { tagIds: definitions.map(t => /** @type {string} */ (t.id)), tagDefinitions: definitions, added };
    }

    /**
     * Once per store (`TAG_META.cardTagsAdopted`): every character's card tags it doesn't carry become public uses of
     * it (`seedCardTags`), so a card's tags stay its tags now that export writes the public uses. A character with no
     * stored assignment order (`TAG_ORDER_FIELD`) gets its card's order, its other tags after. `dry` counts them and
     * changes nothing.
     * @param {{ dry?: boolean }} [options]
     * @returns {Promise<{ done: boolean, characters: number, uses: number, ordered: number }>} `done`: adopted before,
     * nothing counted
     */
    async adoptCardTags({ dry = false } = {}) {
        const [done] = await this.store.meta([TAG_META.cardTagsAdopted]);
        if (done !== null) return { done: true, characters: 0, uses: 0, ordered: 0 };
        let characters = 0;
        let uses = 0;
        let ordered = 0;
        /** @type {string | null} */
        let after = null;
        for (;;) {
            const { entities, more } = await this.store.libraryOfType(TYPE.character, after, IMPORT_BATCH);
            for (const { key } of /** @type {{ key: string }[]} */ (entities)) {
                let added = 0;
                const unordered = orderOf(await this.lib.entity(TYPE.character, key)).length === 0;
                if (dry) {
                    const [card] = await this.lib.cards([key]);
                    const carried = new Set((await this.tagIdsFor([key]))[key] ?? []);
                    const found = await this.findByNames(LibraryTags.cardTagNames(card));
                    added = found.filter(f => !f.tag || !carried.has(/** @type {string} */ (f.tag.id))).length;
                    if (unordered && carried.size + added > 0) ordered++;
                } else {
                    ({ added } = await this.seedCardTags(key));
                    if (unordered && await this.orderAsCard(key)) ordered++;
                }
                if (added > 0) characters++;
                uses += added;
            }
            if (!more || entities.length === 0) break;
            after = entities[entities.length - 1].key;
        }
        if (!dry) await this.store.commit([{ kind: 'metaValue', key: TAG_META.cardTagsAdopted, json: JSON.stringify(Date.now()) }]);
        return { done: false, characters, uses, ordered };
    }

    /**
     * Sets character `avatar`'s assignment order to its card's tag order, the tags its card doesn't name after.
     * @param {string} avatar
     * @returns {Promise<boolean>} whether it stored anything
     */
    async orderAsCard(avatar) {
        const [card] = await this.lib.cards([avatar]);
        const named = (await this.findByNames(LibraryTags.cardTagNames(card))).flatMap(f => (f.tag ? [(f.tag.id)] : []));
        return this.withEntities([avatar], async ([entity]) => {
            if (!entity) return false;
            const carried = (await this.tagIdsFor([avatar]))[avatar] ?? [];
            const state = await this.tagState(entity, carried);
            const order = named.filter(k => carried.includes(k));
            for (const k of state.order) if (!order.includes(k)) order.push(k);
            const next = { uses: state.uses, order };
            if (sameState(next, state.stored)) return false;
            await this.store.commit(stateRecords(entity, next));
            return true;
        });
    }

    /**
     * Character `entity`'s switched uses and assignment order of the tags it carries (`carried`, keys), read through
     * merges: a merged-away tag's switch moves to its target unless the character has its own switch for the target
     * (and is dropped where it matches the target's default), and its place in the order becomes the target's.
     * `stored`: the fields as stored, to tell whether a write is needed.
     * @param {{ values: { field: number | string, json?: string }[] } | null | undefined} entity a character
     * @param {string[]} carried
     * @returns {Promise<TagState & { stored: TagState }>}
     */
    async tagState(entity, carried) {
        const stored = { uses: usesOf(entity), order: orderOf(entity) };
        const keys = [...new Set([...Object.keys(stored.uses), ...stored.order])];
        /** @type {Map<string, string>} */
        const into = new Map();
        (await this.status(keys)).forEach((st, i) => {
            if (st?.state === 'live') into.set(keys[i], keys[i]);
            else if (st?.state === 'deleted' && st.into !== undefined) into.set(keys[i], st.into);
        });
        const has = new Set(carried);
        /** @type {Record<string, boolean>} */
        const uses = {};
        for (const [k, v] of Object.entries(stored.uses)) if (into.get(k) === k && has.has(k)) uses[k] = v;
        const moved = Object.entries(stored.uses).flatMap(([k, v]) => {
            const target = into.get(k);
            return target !== undefined && target !== k && has.has(target) && !Object.hasOwn(uses, target) ? [{ target, v }] : [];
        });
        if (moved.length > 0) {
            const targets = [...new Set(moved.map(m => m.target))];
            const statuses = await this.status(targets);
            const live = statuses.flatMap((st, i) => (st?.state === 'live' ? [{ key: targets[i], id: st.id }] : []));
            const definitions = await this.definitions(live.map(t => t.id));
            const defaults = new Map(live.map((t, i) => [t.key, isPublicByDefault(definitions[i] ?? {})]));
            /** @type {Set<string>} */
            const taken = new Set();
            for (const { target, v } of moved) {
                if (taken.has(target) || !defaults.has(target)) continue;
                taken.add(target);
                if (v !== defaults.get(target)) uses[target] = v;
            }
        }
        /** @type {string[]} */
        const order = [];
        for (const k of stored.order) {
            const target = into.get(k);
            if (target !== undefined && has.has(target) && !order.includes(target)) order.push(target);
        }
        for (const k of carried) if (!order.includes(k)) order.push(k);
        return { uses, order, stored };
    }

    /**
     * @param {string[]} keys characters
     * @returns {Promise<Record<string, TagState>>}
     */
    async tagStates(keys) {
        /** @type {Record<string, TagState>} */
        const result = {};
        const own = [...new Set(keys.map(String))].filter(key => tagEntityTypeOf(key) === 'character');
        const entities = await this.lib.entities(await this.lib.ids(TYPE.character, own), { fields: [TAG_USES_FIELD, TAG_ORDER_FIELD], lists: [] });
        const carried = await this.tagIdsFor(own);
        for (const [i, key] of own.entries()) {
            if (!entities[i]) continue;
            const { uses, order } = await this.tagState(entities[i], carried[key] ?? []);
            result[key] = { uses, order };
        }
        return result;
    }

    /**
     * Each character's switched uses (`TAG_USES_FIELD`) of the tags it carries; a key that isn't a character, or has
     * none, maps to `{}`.
     * @param {unknown[]} keys
     * @returns {Promise<Record<string, Record<string, boolean>>>}
     */
    async useOverrides(keys) {
        const characters = [...new Set(keys.map(String))];
        const states = await this.tagStates(characters);
        return Object.fromEntries(characters.map(key => [key, states[key]?.uses ?? {}]));
    }

    /**
     * Makes character `key`'s use of tag `tagId` public or personal: an override where that isn't the tag's default,
     * none where it is, so the use follows later changes of the default.
     * @param {string} key
     * @param {string} tagId
     * @param {boolean} isPublic
     * @returns {Promise<'ok' | 'not_found' | 'not_assigned'>}
     */
    setUse(key, tagId, isPublic) {
        if (tagEntityTypeOf(key) !== 'character') return Promise.resolve('not_found');
        return this.withEntities([key], async ([entity]) => {
            if (!entity) return 'not_found';
            const [status] = await this.status([tagId]);
            if (status?.state !== 'live') return 'not_found';
            const carried = (await this.tagIdsFor([key]))[key] ?? [];
            if (!carried.includes(tagId)) return 'not_assigned';
            const [definition] = await this.definitions([status.id]);
            const state = await this.tagState(entity, carried);
            if (isPublic === isPublicByDefault(definition ?? {})) delete state.uses[tagId];
            else state.uses[tagId] = isPublic;
            if (!sameState(state, state.stored)) await this.store.commit(stateRecords(entity, state));
            return 'ok';
        });
    }

    /**
     * Gives character `to` the switched uses and the order of character `from`, for the tags both carry; `to`'s
     * other tags follow in its own order.
     * @param {string} from
     * @param {string} to
     */
    async copyTagState(from, to) {
        const source = (await this.tagStates([from]))[from];
        if (!source || tagEntityTypeOf(to) !== 'character') return;
        await this.withEntities([to], async ([entity]) => {
            if (!entity) return;
            const carried = (await this.tagIdsFor([to]))[to] ?? [];
            const own = await this.tagState(entity, carried);
            const has = new Set(carried);
            const order = source.order.filter(k => has.has(k));
            for (const k of own.order) if (!order.includes(k)) order.push(k);
            const uses = Object.fromEntries(Object.entries(source.uses).filter(([k]) => has.has(k)));
            const next = { uses, order };
            if (!sameState(next, own.stored)) await this.store.commit(stateRecords(entity, next));
        });
    }

    /**
     * Names of the tags character `avatar` uses publicly, in the order they were assigned: what its card states.
     * @param {string} avatar
     * @returns {Promise<string[]>}
     */
    async publicTagNames(avatar) {
        const state = (await this.tagStates([avatar]))[avatar];
        if (!state) return [];
        const statuses = await this.status(state.order);
        const live = statuses.flatMap((st, i) => (st?.state === 'live' ? [{ key: state.order[i], id: st.id }] : []));
        const definitions = await this.definitions(live.map(t => t.id));
        return live.flatMap(({ key }, i) => {
            const definition = definitions[i];
            if (!definition || typeof definition.name !== 'string') return [];
            return (Object.hasOwn(state.uses, key) ? state.uses[key] : isPublicByDefault(definition)) ? [definition.name] : [];
        });
    }

    /**
     * @param {string} id
     * @param {Record<string, unknown>} patch
     * @returns {Promise<{ rejected: TagRejection[] }>}
     */
    edit(id, patch) {
        return this.lane(async () => {
            const [status] = await this.status([id]);
            if (status?.state === 'deleted') return { rejected: [{ id, reason: 'deleted' }] };
            if (status?.state !== 'live') return { rejected: [{ id, reason: 'missing' }] };
            const [old] = await this.definitions([status.id]);
            const { sort_order: patchedOrder, ...rest } = patch;
            const seq = Object.hasOwn(patch, 'sort_order') && !(await this.settled()) ? await this.nextSeq() : null;
            const queued = seq === null ? [] : [queueRecord(seq, status.id, { value: patchedOrder })];
            const merged = { ...old, ...(seq === null ? patch : rest), id };
            if (JSON.stringify(merged) !== JSON.stringify(old)) await this.lib.writeTag(/** @type {any} */ (merged), { extra: () => queued });
            else if (queued.length > 0) await this.store.commit(queued);
            return { rejected: [] };
        });
    }

    /**
     * @param {string} id
     * @param {string | null} [mergeInto]
     * @returns {Promise<{ rejected: TagRejection[], mergedInto: string | null, target: Record<string, unknown> | null }>}
     */
    delete(id, mergeInto = null) {
        return this.lane(async () => {
            /**
             * @param {string} tag
             * @param {string} reason
             */
            const reject = (tag, reason) => ({ rejected: [{ id: tag, reason }], mergedInto: null, target: null });
            const [status] = await this.status([id]);
            if (status?.state === 'deleted') return reject(id, 'deleted');
            if (status?.state !== 'live') return reject(id, 'missing');
            /** @type {string | null} */
            let target = null;
            /** @type {Record<string, unknown> | null} */
            let definition = null;
            if (typeof mergeInto === 'string' && mergeInto) {
                if (mergeInto === id) return reject(mergeInto, 'same');
                const [into] = await this.status([mergeInto]);
                if (into?.state === 'deleted' && into.into === undefined) return reject(mergeInto, 'deleted');
                target = into?.state === 'deleted' ? /** @type {string} */ (into.into) : mergeInto;
                const [targetStatus] = into?.state === 'deleted' ? await this.status([target]) : [into];
                if (targetStatus?.state !== 'live') return reject(mergeInto, 'missing');
                [definition] = await this.definitions([targetStatus.id]);
            }
            await this.lib.deleteTag(id, target);
            return { rejected: [], mergedInto: target, target: definition };
        });
    }

    async countUnused() {
        return Number((await this.store.tagUnused(1)).count);
    }

    /**
     * @param {number} limit
     * @returns {Promise<string[]>}
     */
    prune(limit) {
        return this.lane(async () => {
            const { ids } = await this.store.tagUnused(limit);
            if (ids.length === 0) return [];
            await this.store.commit(ids.map((/** @type {bigint} */ tag) => ({ kind: 'tagPrune', tag })));
            const keys = await this.store.tagKeys(ids);
            return keys.filter((/** @type {any} */ k) => k?.state === 'deleted').map((/** @type {any} */ k) => k.key);
        });
    }

    /**
     * @param {object} params
     * @param {keyof typeof TAG_SORTS} params.sort
     * @param {string} [params.search]
     * @param {string} [params.name]
     * @param {string} [params.contains]
     * @param {boolean} [params.counts]
     * @param {string[]} [params.ids]
     * @param {boolean} [params.used]
     * @param {boolean} [params.folders]
     * @param {string} [params.folderType]
     * @param {number} params.pageSize
     * @param {string | null} [params.cursor]
     * @returns {Promise<{ rows: object[], cursor: string | null, more: boolean, counts?: Record<string, number>, approximate?: string[] } | 'invalid-cursor'>}
     */
    async query(params) {
        const sort = TAG_SORTS[params.sort];
        /** @type {Record<string, unknown>} */
        const q = { sort, limit: params.pageSize };
        if (params.used) q.used = true;
        if (params.folders) q.folders = true;
        for (const key of /** @type {const} */ (['folderType', 'search', 'name', 'contains'])) {
            if (typeof params[key] === 'string') q[key] = params[key];
        }
        if (params.ids) {
            const statuses = await this.status([...new Set(params.ids)]);
            q.ids = statuses.filter(s => s?.state === 'live').map(s => /** @type {TagStatus} */ (s).id);
        }
        if (sort === TAG_SORTS.manual) {
            const overlay = await this.manualOverlay();
            const cursor = typeof params.cursor === 'string' ? decodeCursor(params.cursor) : null;
            if (overlay || cursor?.base !== undefined) {
                return this.overlayQuery(params, q, overlay ?? { base: TAG_SORTS.manual, baseTag: 0, queue: [] }, cursor);
            }
        }
        if (typeof params.cursor === 'string') {
            const after = Buffer.from(params.cursor, 'base64url');
            if (after.length === 0 || after[0] !== sort) return 'invalid-cursor';
            q.after = after;
        }
        let page;
        try {
            page = await this.store.tagPage(q);
        } catch (err) {
            if (/** @type {Error} */ (err).message === 'invalid-cursor') return 'invalid-cursor';
            throw err;
        }
        const rows = /** @type {Record<string, unknown>[]} */ ((await this.definitions(page.ids)).filter(d => d !== null));
        const result = { rows, cursor: page.cursor ? page.cursor.toString('base64url') : null, more: page.more };
        if (!params.counts) return result;
        return { ...result, ...(await this.counts(page.ids, rows.map(r => /** @type {string} */ (r.id)))) };
    }

    /**
     * @param {bigint[]} ids
     * @param {string[]} keys
     */
    async counts(ids, keys) {
        const found = ids.length > 0 ? await this.store.tagCounts(ids) : [];
        /** @type {Record<string, number>} */
        const counts = {};
        /** @type {string[]} */
        const approximate = [];
        found.forEach((/** @type {{ count: number, approximate: boolean }} */ c, /** @type {number} */ i) => {
            counts[keys[i]] = Number(c.count);
            if (c.approximate) approximate.push(keys[i]);
        });
        return { counts, approximate };
    }

    /**
     * `known` collects every live tag requested or merged into, whether returned in `tags` or listed in `unchanged`.
     * @param {unknown[]} ids
     * @param {Record<string, string>} [known]
     */
    async byIds(ids, known) {
        const uniqueIds = [...new Set(ids.map(String))];
        const statuses = await this.status(uniqueIds);
        /** @type {Record<string, string>} */
        const merged = {};
        /** @type {string[]} */
        const deletedIds = [];
        /** @type {bigint[]} */
        const live = [];
        statuses.forEach((s, i) => {
            if (s?.state === 'live') live.push(s.id);
            else if (s?.state === 'deleted' && s.into !== undefined) merged[uniqueIds[i]] = s.into;
            else deletedIds.push(uniqueIds[i]);
        });
        const requestedSet = new Set(uniqueIds);
        const targets = [...new Set(Object.values(merged))].filter(k => !requestedSet.has(k));
        for (const s of await this.status(targets)) if (s?.state === 'live') live.push(s.id);
        const tags = /** @type {Record<string, unknown>[]} */ ((await this.definitions(live)).filter(d => d !== null));
        if (!known) return { tags, deletedIds, merged };
        /** @type {string[]} */
        const unchanged = [];
        const changed = tags.filter((tag) => {
            const id = /** @type {string} */ (tag.id);
            if (!Object.hasOwn(known, id) || known[id] !== contentHashOf(tag)) return true;
            unchanged.push(id);
            return false;
        });
        return { tags: changed, deletedIds, merged, unchanged, live: tags };
    }

    /**
     * @param {string[]} names
     * @returns {Promise<{ name: string, tag: Record<string, unknown> | null }[]>}
     */
    async findByNames(names) {
        const distinct = [...new Set(names)];
        /** @type {(bigint | null)[]} */
        const found = distinct.length > 0 ? await this.store.tagByNames(distinct) : [];
        const unfound = distinct.filter((_, i) => found[i] === null);
        if (unfound.length > 0) {
            const deletedByName = /** @type {(bigint | null)[]} */ (await this.store.deletedTagByNames(unfound));
            const deletedTagIds = /** @type {bigint[]} */ (deletedByName.filter(t => t !== null));
            const intoOf = new Map((deletedTagIds.length > 0 ? await this.store.tagKeys(deletedTagIds) : []).map((/** @type {any} */ k, /** @type {number} */ i) => [deletedTagIds[i], k?.into ?? null]));
            const intoKeys = /** @type {string[]} */ ([...new Set([...intoOf.values()].filter(k => k !== null))]);
            const intoIds = new Map((await this.status(intoKeys)).map((s, i) => [intoKeys[i], s?.state === 'live' ? s.id : null]));
            unfound.forEach((name, j) => {
                const into = deletedByName[j] === null ? null : intoOf.get(deletedByName[j]) ?? null;
                found[distinct.indexOf(name)] = into === null ? null : intoIds.get(into) ?? null;
            });
        }
        const definitions = await this.definitions(found.filter((/** @type {bigint | null} */ t) => t !== null));
        let next = 0;
        return distinct.map((name, i) => ({ name, tag: found[i] === null ? null : definitions[next++] }));
    }

    /**
     * @param {unknown} sinceSeq
     * @param {{ limit: number }} options
     */
    async changes(sinceSeq, { limit }) {
        const usable = typeof sinceSeq === 'number' && Number.isSafeInteger(sinceSeq) && sinceSeq >= 0;
        const feed = await this.store.tagFeed('tags', BigInt(usable ? sinceSeq : 0), usable ? limit : 0);
        const end = Number(feed.end);
        if (!usable || /** @type {number} */ (sinceSeq) > end) return { seq: end, reset: true, tags: [], removed: [], hasMore: false };
        const entries = /** @type {{ pos: bigint, id: bigint }[]} */ (feed.entries);
        const keys = await this.store.tagKeys(entries.map(e => e.id));
        /** @type {bigint[]} */
        const live = [];
        /** @type {{ id: string, mergedInto: string | null }[]} */
        const removed = [];
        keys.forEach((/** @type {any} */ k, /** @type {number} */ i) => {
            if (k?.state === 'live') live.push(entries[i].id);
            else if (k) removed.push({ id: k.key, mergedInto: k.into ?? null });
        });
        const tags = (await this.definitions(live)).filter(d => d !== null);
        const seq = entries.length > 0 ? Number(entries[entries.length - 1].pos) : /** @type {number} */ (sinceSeq);
        return { seq, reset: false, tags, removed, hasMore: feed.more };
    }

    async changesSeq() {
        return Number((await this.store.tagFeed('tags', 0n, 0)).end);
    }

    async entityChangesEnd() {
        const end = Number((await this.store.tagFeed('entities', 0n, 0)).end);
        return { seq: end, groupsVersion: end };
    }

    /**
     * @param {{ sinceSeq: unknown, sinceGroupsVersion: unknown }} cursors
     * @param {{ limit: number }} options
     */
    async entityChanges({ sinceSeq, sinceGroupsVersion }, { limit }) {
        const isCursor = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
        const usable = isCursor(sinceSeq) && isCursor(sinceGroupsVersion);
        const from = usable ? Math.min(/** @type {number} */ (sinceSeq), /** @type {number} */ (sinceGroupsVersion)) : 0;
        const feed = await this.store.tagFeed('entities', BigInt(from), usable ? limit : 0);
        const end = Number(feed.end);
        if (!usable || /** @type {number} */ (sinceSeq) > end || /** @type {number} */ (sinceGroupsVersion) > end) {
            return { seq: end, groupsVersion: end, endSeq: end, endGroupsVersion: end, reset: true, ids: [], hasMore: false };
        }
        const entries = /** @type {{ pos: bigint, id: bigint }[]} */ (feed.entries);
        const keys = entries.length > 0 ? await this.store.libraryKeys(entries.map(e => e.id)) : [];
        const ids = keys.filter((/** @type {any} */ k) => k !== null && k.type !== TYPE.tag).map((/** @type {any} */ k) => k.key);
        const seq = entries.length > 0 ? Number(entries[entries.length - 1].pos) : from;
        return { seq, groupsVersion: seq, endSeq: end, endGroupsVersion: end, reset: false, ids, hasMore: feed.more };
    }

    /**
     * @param {unknown[]} keys
     * @returns {Promise<(bigint | null)[]>}
     */
    async entityIds(keys) {
        const types = keys.map(k => tagEntityTypeOf(k));
        /** @type {(bigint | null)[]} */
        const out = keys.map(() => null);
        for (const [type, code] of /** @type {const} */ ([['character', TYPE.character], ['group', TYPE.group]])) {
            const at = types.flatMap((t, i) => (t === type ? [i] : []));
            if (at.length === 0) continue;
            const ids = await this.lib.ids(code, at.map(i => String(keys[i])));
            at.forEach((i, j) => { out[i] = ids[j]; });
        }
        return out;
    }

    /**
     * @param {bigint[]} tags
     * @returns {Promise<(string | null)[]>}
     */
    async tagKeys(tags) {
        if (tags.length === 0) return [];
        return (await this.store.tagKeys(tags)).map((/** @type {any} */ k) => k?.key ?? null);
    }

    /**
     * @param {unknown[]} keys
     * @returns {Promise<Record<string, string[]>>}
     */
    async tagIdsFor(keys) {
        /** @type {Record<string, string[]>} */
        const result = {};
        const distinct = [];
        for (const key of keys) {
            const k = String(key);
            if (Object.hasOwn(result, k)) continue;
            result[k] = [];
            distinct.push(key);
        }
        const ids = await this.entityIds(distinct);
        const present = /** @type {bigint[]} */ (ids.filter(id => id !== null));
        const carried = present.length > 0 ? await this.store.libraryTagIds(present) : [];
        const tagKeys = new Map();
        const allTags = [...new Set(carried.flat())];
        (await this.tagKeys(allTags)).forEach((k, i) => tagKeys.set(allTags[i], k));
        let next = 0;
        ids.forEach((id, i) => {
            if (id === null) return;
            const tags = carried[next++].map((/** @type {bigint} */ t) => tagKeys.get(t)).filter((/** @type {string | null} */ k) => k !== null);
            result[String(distinct[i])] = normalizeTagIds(tags);
        });
        return result;
    }

    /**
     * @param {string} key
     * @returns {Promise<{ id: bigint, key: string, reason: 'merged' | null, defined: boolean } | { id: null, reason: 'deleted' }>}
     */
    async assignable(key) {
        const [status] = await this.status([key]);
        if (status?.state === 'deleted') {
            if (status.into === undefined) return { id: null, reason: 'deleted' };
            const [target] = await this.status([status.into]);
            return { id: /** @type {TagStatus} */ (target).id, key: status.into, reason: 'merged', defined: true };
        }
        if (status) return { id: status.id, key, reason: null, defined: status.state === 'live' };
        return this.lane(async () => {
            const [again] = await this.status([key]);
            if (again) return this.assignable(key);
            const id = this.lib.nextId++;
            await this.store.commit([{ kind: 'entityCreate', entity: id, type: TYPE.tag, key, added: Date.now() }]);
            return { id, key, reason: null, defined: false };
        });
    }

    /**
     * @template T
     * @param {string[]} keys
     * @param {(entities: (import('./library-engine.js').StoredEntity | null)[]) => Promise<T>} write
     * @returns {Promise<T>}
     */
    withEntities(keys, write) {
        const typeOf = (/** @type {string} */ key) => (tagEntityTypeOf(key) === 'character' ? TYPE.character : TYPE.group);
        const order = [...new Set(keys)].sort((a, b) => `${typeOf(a)}:${a}`.localeCompare(`${typeOf(b)}:${b}`));
        const run = async () => {
            const entities = await this.lib.entities(await Promise.all(keys.map(async key => (await this.lib.ids(typeOf(key), [key]))[0])));
            return write(entities);
        };
        return order.reduceRight((inner, key) => () => this.lib.serialized(typeOf(key), key, inner), run)();
    }

    /**
     * @param {string} key
     * @param {string} tagId
     * @returns {Promise<{ result: 'ok' | 'not_found', assigned: string | null, reason: 'merged' | 'deleted' | null, defined: boolean }>}
     */
    assign(key, tagId) {
        const notFound = { result: /** @type {const} */ ('not_found'), assigned: null, reason: null, defined: false };
        if (tagEntityTypeOf(key) === null) return Promise.resolve(notFound);
        return this.withEntities([key], async ([entity]) => {
            if (!entity) return notFound;
            const tag = await this.assignable(tagId);
            if (tag.id === null) {
                console.warn(`[library-engine-tags] Not assigned to ${key}: tag deleted with no merge target: ${tagId}`);
                return { result: 'ok', assigned: null, reason: 'deleted', defined: false };
            }
            if (!entity.tags.includes(tag.id)) {
                const assign = { kind: 'tagAssign', entity: entity.id, tag: tag.id, assigned: true };
                if (tagEntityTypeOf(key) !== 'character') await this.store.commit([assign]);
                else {
                    const state = await this.tagState(entity, (await this.tagIdsFor([key]))[key] ?? []);
                    if (!state.order.includes(tag.key)) state.order.push(tag.key);
                    await this.store.commit([assign, ...stateRecords(entity, state)]);
                }
            }
            return { result: 'ok', assigned: tag.key, reason: tag.reason, defined: tag.defined };
        });
    }

    /**
     * @param {string} key
     * @param {string} tagId
     * @returns {Promise<'ok' | 'deleted'>}
     */
    async unassign(key, tagId) {
        if (tagEntityTypeOf(key) === null) return 'ok';
        const [status] = await this.status([tagId]);
        if (!status) return 'ok';
        if (status.state === 'deleted') return 'deleted';
        return this.withEntities([key], async ([entity]) => {
            if (!entity?.tags.includes(status.id)) return 'ok';
            const unassign = { kind: 'tagAssign', entity: entity.id, tag: status.id, assigned: false };
            if (tagEntityTypeOf(key) !== 'character') {
                await this.store.commit([unassign]);
                return 'ok';
            }
            const carried = ((await this.tagIdsFor([key]))[key] ?? []).filter(k => k !== tagId);
            const state = await this.tagState(entity, carried);
            await this.store.commit([unassign, ...(sameState(state, state.stored) ? [] : stateRecords(entity, state))]);
            return 'ok';
        });
    }

    /**
     * @param {import('./library-engine.js').StoredEntity} to
     * @param {bigint[]} tags
     */
    addRecords(to, tags) {
        const has = new Set(to.tags);
        return [...new Set(tags)].filter(t => !has.has(t)).map(tag => ({ kind: 'tagAssign', entity: to.id, tag, assigned: true }));
    }

    /**
     * @returns {Promise<Queued[]>}
     */
    async queue() {
        /** @type {Queued[]} */
        const out = [];
        let after = 0;
        for (;;) {
            const page = await this.store.tagQueue(after, 1000);
            out.push(...page.entries);
            if (!page.more) return out;
            after = out[out.length - 1].seq;
        }
    }

    async nextSeq() {
        const queue = await this.queue();
        return queue.length > 0 ? queue[queue.length - 1].seq + 1 : 1;
    }

    async settled() {
        const [pass, queue] = await Promise.all([this.store.tagPass(), this.store.tagQueue(0, 1)]);
        return pass.mode === undefined && queue.entries.length === 0;
    }

    /**
     * @param {bigint[]} ids
     * @returns {Promise<OrderInfo[]>}
     */
    async orderInfo(ids) {
        if (ids.length === 0) return [];
        return (await this.lib.entities(ids)).map((e) => {
            if (!e) return /** @type {any} */ (null);
            const def = tagDefinition(e);
            return { id: e.id, key: e.key, name: def.name, order: e.tagOrder ?? null, raw: def.sort_order, hasRaw: Object.hasOwn(def, 'sort_order') };
        });
    }

    /**
     * @param {OrderInfo} info
     * @param {unknown} value
     * @param {number} [pass]
     */
    orderRecords(info, value, pass) {
        const records = [];
        const json = JSON.stringify(value);
        if (!info.hasRaw || JSON.stringify(info.raw) !== json) records.push({ kind: 'jsonValue', entity: info.id, field: `${TAG_KEY_PREFIX}sort_order`, json });
        const order = tagDerivedColumns({ sort_order: value }).sortOrder;
        const coerced = order === null ? {} : { order };
        if (pass !== undefined) records.push({ kind: 'tagPassOrder', tag: info.id, ...coerced, pass });
        else if (info.order !== order) records.push({ kind: 'tagOrder', tag: info.id, ...coerced });
        return records;
    }

    /**
     * @param {OrderInfo} info
     */
    restoreRecords(info) {
        const field = `${TAG_KEY_PREFIX}sort_order`;
        return [
            info.hasRaw ? { kind: 'jsonValue', entity: info.id, field, json: JSON.stringify(info.raw) } : { kind: 'valueDelete', entity: info.id, field },
            { kind: 'tagOrder', tag: info.id, ...(info.order === null ? {} : { order: info.order }) },
        ];
    }

    /**
     * @param {string} key
     * @param {string} anchorKey
     * @returns {Promise<{ rejected: TagRejection[], moved?: bigint, anchor?: bigint }>}
     */
    async readMove(key, anchorKey) {
        if (key === anchorKey) return { rejected: [{ id: key, reason: 'same' }] };
        const statuses = await this.status([key, anchorKey]);
        /** @type {TagRejection[]} */
        const rejected = [];
        [key, anchorKey].forEach((k, i) => {
            if (statuses[i]?.state === 'deleted') rejected.push({ id: k, reason: 'deleted' });
            else if (statuses[i]?.state !== 'live') rejected.push({ id: k, reason: 'missing' });
        });
        return { rejected, moved: statuses[0]?.id, anchor: statuses[1]?.id };
    }

    /**
     * @param {bigint} from
     * @param {{ down: boolean, inclusive: boolean, skip: bigint | null, limit: number }} options
     * @returns {Promise<OrderInfo[]>}
     */
    async manualRows(from, { down, inclusive, skip, limit }) {
        /** @type {bigint[]} */
        const ids = [];
        if (inclusive && from !== skip) ids.push(from);
        let [after] = await this.store.tagPositions(TAG_SORTS.manual, [{ id: from }]);
        while (ids.length < limit && after) {
            const page = await this.store.tagPage({ sort: TAG_SORTS.manual, ordered: true, reverse: down, after, limit: limit - ids.length + 1, cap: Number.MAX_SAFE_INTEGER });
            for (const id of page.ids) if (id !== skip && ids.length < limit) ids.push(id);
            after = page.cursor;
        }
        return this.orderInfo(ids);
    }

    /**
     * @param {OrderInfo} moved
     * @param {OrderInfo} anchor
     * @param {'before' | 'after'} side
     * @returns {Promise<{ info: OrderInfo, value: number }[] | 'no-room'>}
     */
    async placeNextTo(moved, anchor, side) {
        const a = /** @type {number} */ (anchor.order);
        const [neighbour] = await this.manualRows(anchor.id, { down: side === 'before', inclusive: false, skip: null, limit: 1 });
        if (neighbour?.id === moved.id) return [];
        /** @type {number | undefined} */
        let value;
        if (neighbour) {
            const b = /** @type {number} */ (neighbour.order);
            const m = (a + b) / 2;
            if (Number.isFinite(m) && Math.min(a, b) < m && m < Math.max(a, b)) value = m;
        } else {
            const v = (side === 'after' ? valuesAfter(a, 1) : valuesBefore(a, 1)).at(0);
            if (v !== undefined && Number.isFinite(v) && (side === 'after' ? v > a : v < a)) value = v;
        }
        if (value !== undefined) return [{ info: moved, value }];

        for (let size = MOVE_WINDOW; ; size *= 2) {
            const half = size / 2;
            const left = await this.manualRows(anchor.id, { down: true, inclusive: side === 'after', skip: moved.id, limit: half + 1 });
            const right = await this.manualRows(anchor.id, { down: false, inclusive: side === 'before', skip: moved.id, limit: half + 1 });
            const leftBound = left.length > half ? left.pop() : undefined;
            const rightBound = right.length > half ? right.pop() : undefined;
            const sequence = [...left.reverse(), moved, ...right];
            const n = sequence.length;
            const lo = leftBound && leftBound.order !== -Infinity ? /** @type {number} */ (leftBound.order) : null;
            const hi = rightBound && rightBound.order !== Infinity ? /** @type {number} */ (rightBound.order) : null;
            const values = lo !== null && hi !== null
                ? sequence.map((_, i) => lo + (hi - lo) * (i + 1) / (n + 1))
                : lo !== null ? valuesAfter(lo, n) : hi !== null ? valuesBefore(hi, n) : valuesAfter(0, n);
            const valid = values.length === n && values.every((v, i) => Number.isFinite(v)
                && (i === 0 ? lo === null || v > lo : v > values[i - 1])
                && (i < n - 1 || hi === null || v < hi));
            if (valid) return sequence.flatMap((info, i) => (values[i] === info.order ? [] : [{ info, value: values[i] }]));
            if (!leftBound && !rightBound) return 'no-room';
        }
    }

    /**
     * @param {OrderInfo} anchor
     * @param {OrderInfo} moved
     * @returns {Promise<{ info: OrderInfo, value: number }[] | 'unordered' | 'no-room'>}
     */
    async numberTail(anchor, moved) {
        /** @type {bigint[]} */
        const ids = [];
        /** @type {Buffer | undefined} */
        let after;
        let found = false;
        while (!found && ids.length < WORK_CAP) {
            const page = await this.store.tagPage({ sort: TAG_SORTS.manual, ordered: false, limit: Math.min(1000, WORK_CAP - ids.length), cap: Number.MAX_SAFE_INTEGER, ...(after ? { after } : {}) });
            for (const id of page.ids) {
                ids.push(id);
                if (id === anchor.id) {
                    found = true;
                    break;
                }
            }
            if (!page.cursor) break;
            after = page.cursor;
        }
        if (!found) return 'unordered';
        const infos = await this.orderInfo(ids.filter(id => id !== moved.id));
        const max = await this.store.tagMaxOrder();
        const values = valuesAfter(Math.max(0, max ?? 0), infos.length);
        if (values.length < infos.length) return 'no-room';
        return infos.map((info, i) => ({ info, value: values[i] }));
    }

    /**
     * @param {string} key
     * @param {string} anchorKey
     * @param {'before' | 'after'} side
     * @returns {Promise<{ rejected: TagRejection[], records: object[], sortOrders: { id: string, sort_order: number }[], warnings: string[] }>}
     */
    async applyMove(key, anchorKey, side) {
        const tagMove = await this.readMove(key, anchorKey);
        if (tagMove.rejected.length > 0) return { rejected: tagMove.rejected, records: [], sortOrders: [], warnings: [] };
        const ids = /** @type {bigint[]} */ ([tagMove.moved, tagMove.anchor]);
        let [moved, anchor] = await this.orderInfo(ids);
        const none = { rejected: [], records: [], sortOrders: [], warnings: [] };
        const noRoom = () => ({ ...none, rejected: [{ id: key, reason: 'no-room' }], warnings: [`[library-engine-tags] Couldn't move tag ${label(moved)} ${side} ${label(anchor)}: there is no room for a sort_order there.`] });
        /** @type {{ info: OrderInfo, value: number }[]} */
        let tail = [];
        if (anchor.order === null) {
            if (side === 'before' && moved.order === null) {
                const [pos] = await this.store.tagPositions(TAG_SORTS.manual, [{ id: anchor.id }]);
                const [previous] = (await this.store.tagPage({ sort: TAG_SORTS.manual, ordered: false, reverse: true, after: pos, limit: 1 })).ids;
                if (previous === moved.id) return none;
            }
            const numbered = await this.numberTail(anchor, moved);
            if (numbered === 'unordered') return { ...none, rejected: [{ id: anchorKey, reason: 'unordered' }] };
            if (numbered === 'no-room') return noRoom();
            tail = numbered;
            await this.store.commit(tail.flatMap(w => this.orderRecords(w.info, w.value)));
            [moved, anchor] = await this.orderInfo([moved.id, anchor.id]);
        }
        const placed = await this.placeNextTo(moved, anchor, side);
        if (placed === 'no-room') {
            if (tail.length > 0) await this.store.commit(tail.flatMap(w => this.restoreRecords(w.info)));
            return noRoom();
        }
        const replaced = tail.filter(w => w.info.hasRaw).map(w => `  ${label(w.info)}: ${JSON.stringify(w.info.raw)}`);
        return {
            rejected: [],
            records: placed.flatMap(w => this.orderRecords(w.info, w.value)),
            sortOrders: [...tail, ...placed].map(w => ({ id: w.info.key, sort_order: w.value })),
            warnings: replaced.length === 0 ? [] : [`[library-engine-tags] Tag move: ${replaced.length} tag(s) with a non-numeric sort_order renumbered; old values:\n${replaced.join('\n')}`],
        };
    }

    /**
     * @param {string} key
     * @param {{ before?: string, after?: string }} placement
     * @returns {Promise<{ rejected: TagRejection[], sortOrders: { id: string, sort_order: number }[], queued?: true }>}
     */
    moveDefinition(key, placement) {
        const side = placement.before !== undefined ? 'before' : 'after';
        const anchorKey = /** @type {string} */ (placement.before ?? placement.after);
        return this.lane(async () => {
            if (!(await this.settled())) {
                const tagMove = await this.readMove(key, anchorKey);
                if (tagMove.rejected.length > 0) return { rejected: tagMove.rejected, sortOrders: [] };
                await this.store.commit([queueRecord(await this.nextSeq(), /** @type {bigint} */ (tagMove.moved), { after: side === 'after', anchor: tagMove.anchor })]);
                return { rejected: [], sortOrders: [], queued: /** @type {const} */ (true) };
            }
            const result = await this.applyMove(key, anchorKey, side);
            if (result.records.length > 0) await this.store.commit(result.records);
            for (const line of result.warnings) console.warn(line);
            return { rejected: result.rejected, sortOrders: [...new Map(result.sortOrders.map(w => [w.id, w])).values()] };
        });
    }

    /**
     * @param {string} key
     * @param {{ before?: string, after?: string }} placement
     * @param {'alphabetical' | 'by_entries'} mode
     * @returns {Promise<{ rejected: TagRejection[], queued: boolean }>}
     */
    reorderDefinitions(key, placement, mode) {
        const side = placement.before !== undefined ? 'before' : 'after';
        const anchorKey = /** @type {string} */ (placement.before ?? placement.after);
        return this.lane(async () => {
            const tagMove = await this.readMove(key, anchorKey);
            if (tagMove.rejected.length > 0) return { rejected: tagMove.rejected, queued: false };
            const { pass } = await this.store.tagPass();
            await this.store.commit([
                { kind: 'tagPass', pass: pass + 1, mode: TAG_SORTS[mode], phase: PHASE.walk, n: 0 },
                queueRecord(await this.nextSeq(), /** @type {bigint} */ (tagMove.moved), { after: side === 'after', anchor: tagMove.anchor }),
            ]);
            return { rejected: [], queued: true };
        });
    }

    async stopPass() {
        this.passStopped = true;
        await this.passRun;
    }

    /**
     * @returns {Promise<void>}
     */
    startPass() {
        this.passRequested = true;
        if (this.passRun) return this.passRun;
        this.passRun = (async () => {
            try {
                while (this.passRequested && !this.passStopped) {
                    this.passRequested = false;
                    while (!this.passStopped && await this.lane(() => this.passStep())) await delay(PASS_PAUSE_MS);
                }
            } catch (err) {
                console.error('[library-engine-tags] tag reorder pass stopped:', err);
            } finally {
                this.passRun = null;
            }
        })();
        return this.passRun;
    }

    /**
     * @returns {Promise<boolean>}
     */
    async passStep() {
        const st = await this.store.tagPass();
        if (st.mode === undefined) return false;
        const record = (/** @type {object} */ fields) => ({ kind: 'tagPass', pass: st.pass, mode: st.mode, ...fields });
        if (st.phase === PHASE.walk) {
            const page = await this.store.tagPage({ sort: st.mode, limit: this.passBatch, cap: Number.MAX_SAFE_INTEGER, ...(st.after ? { after: st.after } : {}) });
            const infos = (await this.orderInfo(page.ids)).filter(i => i !== null);
            let n = st.n ?? 0;
            const records = [];
            const replaced = [];
            for (const info of infos) {
                if (info.hasRaw && tagDerivedColumns({ sort_order: info.raw }).sortOrder === null) replaced.push(`  ${label(info)}: ${JSON.stringify(info.raw)}`);
                records.push(...this.orderRecords(info, n++, st.pass));
            }
            records.push(page.cursor ? record({ phase: PHASE.walk, n, after: page.cursor }) : record({ phase: PHASE.sweep }));
            await this.store.commit(records);
            this.warnReplaced(st.pass, replaced);
            if (infos.length > 0) this.emit('tag-changes');
            return true;
        }
        if (st.phase === PHASE.sweep) {
            if (st.stamped >= st.live) {
                await this.store.commit([record({ phase: PHASE.drain })]);
                return true;
            }
            const page = await this.store.tagPage({ sort: st.mode, unstamped: st.pass, limit: this.passBatch, cap: WORK_CAP, ...(st.after ? { after: st.after } : {}) });
            if (page.ids.length === 0 && !page.cursor) {
                if (!st.after) {
                    console.error(`[library-engine-tags] Tag reorder pass ${st.pass}: ${st.live - st.stamped} live tag(s) counted unstamped but none found; draining`);
                    await this.store.commit([record({ phase: PHASE.drain })]);
                } else {
                    await this.store.commit([record({ phase: PHASE.sweep })]);
                }
                return true;
            }
            const infos = (await this.orderInfo(page.ids)).filter(i => i !== null);
            const max = await this.store.tagMaxOrder();
            const values = valuesAfter(Math.max(0, max ?? 0), infos.length);
            const records = [];
            const replaced = [];
            const unplaced = [];
            infos.forEach((info, i) => {
                if (values[i] === undefined) {
                    unplaced.push(`  ${label(info)}`);
                    records.push({ kind: 'tagPassOrder', tag: info.id, ...(info.order === null ? {} : { order: info.order }), pass: st.pass });
                    return;
                }
                if (info.hasRaw && tagDerivedColumns({ sort_order: info.raw }).sortOrder === null) replaced.push(`  ${label(info)}: ${JSON.stringify(info.raw)}`);
                records.push(...this.orderRecords(info, values[i], st.pass));
            });
            records.push(record({ phase: PHASE.sweep, ...(page.cursor ? { after: page.cursor } : {}) }));
            await this.store.commit(records);
            this.warnReplaced(st.pass, replaced);
            if (unplaced.length > 0) console.warn(`[library-engine-tags] Tag reorder pass ${st.pass}: ${unplaced.length} tag(s) left in place: no finite sort_order above the current max:\n${unplaced.join('\n')}`);
            if (infos.length > 0) this.emit('tag-changes');
            return true;
        }
        const [entry] = (await this.store.tagQueue(0, 1)).entries;
        if (!entry) {
            await this.store.commit([{ kind: 'tagPass', pass: st.pass }]);
            console.log(`[library-engine-tags] tag reorder pass ${st.pass} done`);
            this.emit('tag-order-settled');
            return false;
        }
        await this.applyQueued(/** @type {Queued} */ (entry));
        return true;
    }

    /**
     * @param {Queued} entry
     */
    async applyQueued(entry) {
        const pop = { kind: 'tagQueuePop', seq: entry.seq };
        const [key, anchorKey] = await this.tagKeys([entry.tag, ...(entry.anchor === undefined ? [] : [entry.anchor])]);
        if (key === null) {
            await this.store.commit([pop]);
            return;
        }
        if (entry.anchor === undefined) {
            const [status] = await this.status([key]);
            const [info] = status?.state === 'live' ? await this.orderInfo([status.id]) : [null];
            const value = JSON.parse(/** @type {string} */ (entry.value));
            const records = info && !(info.hasRaw && JSON.stringify(info.raw) === JSON.stringify(value)) ? this.orderRecords(info, value) : [];
            await this.store.commit([...records, pop]);
            if (records.length > 0) this.emit('tag-changes');
            return;
        }
        const result = await this.applyMove(key, /** @type {string} */ (anchorKey), entry.after ? 'after' : 'before');
        await this.store.commit([...result.records, pop]);
        for (const line of result.warnings) console.warn(line);
        if (result.sortOrders.length > 0) this.emit('tag-changes');
        const dropped = result.rejected.some(r => r.reason === 'same' || (r.id === key && (r.reason === 'deleted' || r.reason === 'missing')));
        if (result.rejected.length === 0 || dropped) return;
        const pair = /** @type {string[]} */ ([key, anchorKey]);
        const names = await this.definitions((await this.status(pair)).map(st => (st?.state === 'live' ? st.id : 0n)));
        const nameOf = (/** @type {Record<string, unknown> | null} */ d) => (typeof d?.name === 'string' ? d.name : null);
        for (const r of result.rejected) {
            /** @type {TagMoveFailed} */
            const failed = { tagId: key, tagName: nameOf(names[0]), anchorId: anchorKey, anchorName: nameOf(names[1]), rejectedId: r.id, reason: r.reason === 'missing' ? 'deleted' : r.reason };
            console.warn(`[library-engine-tags] Couldn't move tag ${key} next to ${anchorKey}: ${failed.reason} (${r.id}).`);
            this.emit('tag-move-failed', failed);
        }
    }

    /**
     * @param {number} pass
     * @param {string[]} replaced
     */
    warnReplaced(pass, replaced) {
        if (replaced.length > 0) console.warn(`[library-engine-tags] Tag reorder pass ${pass}: ${replaced.length} tag(s) with a non-numeric sort_order renumbered; old values:\n${replaced.join('\n')}`);
    }

    /**
     * @returns {Promise<{ base: number, baseTag: number, queue: Queued[] } | null>}
     */
    async manualOverlay() {
        const [pass, queue] = await Promise.all([this.store.tagPass(), this.queue()]);
        const passBase = pass.mode !== undefined && pass.phase !== PHASE.drain;
        if (!passBase && queue.length === 0) return null;
        return { base: passBase ? /** @type {number} */ (pass.mode) : TAG_SORTS.manual, baseTag: passBase ? pass.pass : 0, queue };
    }

    /**
     * @param {Parameters<LibraryTags['query']>[0]} params
     * @param {Record<string, unknown>} q
     * @param {{ base: number, baseTag: number, queue: Queued[] }} overlay
     * @param {OverlayCursor | { plain: Buffer } | null} cursor
     */
    async overlayQuery(params, q, { base, baseTag, queue }, cursor) {
        /** @type {OverlayCursor | null} */
        let after = null;
        if (cursor && 'plain' in cursor) {
            if (baseTag !== 0 || cursor.plain[0] !== TAG_SORTS.manual) return 'invalid-cursor';
            after = { base: 0, pos: cursor.plain, g: 0, i: 0, due: null };
        } else if (cursor) {
            if (cursor.base !== baseTag) return 'invalid-cursor';
            after = cursor;
        } else if (typeof params.cursor === 'string') {
            return 'invalid-cursor';
        }
        const ids = [...new Set(queue.flatMap(e => [e.tag, ...(e.anchor === undefined ? [] : [e.anchor])]))];
        const keys = ids.length > 0 ? await this.store.tagKeys(ids) : [];
        const live = new Set(ids.filter((_, i) => keys[i]?.state === 'live').map(String));
        const stored = baseTag === 0;
        /** @type {Map<string, { key: OverlayKey, due: string | null }>} */
        const placed = new Map();
        /** @type {{ id: bigint, order?: number | null }[]} */
        const items = [];
        const queuedPositions = [...foldQueue(queue, live)].filter(([, p]) => stored || 'anchor' in p);
        for (const [t, p] of queuedPositions) {
            if ('anchor' in p) items.push(stored && 'valued' in p ? { id: BigInt(p.anchor), order: p.valued } : { id: BigInt(p.anchor) });
            else items.push({ id: BigInt(t), order: p.value });
        }
        const positions = items.length > 0 ? await this.store.tagPositions(base, items) : [];
        queuedPositions.forEach(([t, p], n) => {
            const pos = positions[n];
            if (!pos) return;
            if ('anchor' in p) placed.set(t, { key: { pos, g: p.g, i: p.i }, due: p.g === -1 && !(stored && 'valued' in p) ? p.anchor : null });
            else placed.set(t, { key: { pos, g: 0, i: 0 }, due: null });
        });
        const filters = { ...q, sort: base };
        delete filters.limit;
        delete filters.ids;
        const passing = async (/** @type {bigint[]} */ passingIds) => (passingIds.length === 0 ? new Set() : new Set((await this.store.tagPage({ ...filters, ids: passingIds, limit: passingIds.length })).ids.map(String)));
        const pageSize = params.pageSize;
        /** @type {{ id: bigint, key: OverlayKey, due: string | null }[]} */
        const pageTags = [];
        const done = (/** @type {boolean} */ more) => this.overlayResult(params, pageTags, baseTag, more, pageTags.length === pageSize || more);

        if (q.ids) {
            const passingIds = [...(await passing(/** @type {bigint[]} */ (q.ids)))].map(BigInt);
            const own = passingIds.filter(id => !placed.has(String(id)));
            const ownPos = own.length > 0 ? await this.store.tagPositions(base, own.map(id => ({ id }))) : [];
            const all = [
                ...own.flatMap((id, n) => (ownPos[n] ? [{ id, key: { pos: ownPos[n], g: 0, i: 0 }, due: null }] : [])),
                ...passingIds.filter(id => placed.has(String(id))).map(id => ({ id, ...(placed.get(String(id))) })),
            ].filter(e => !after || compareKeys(e.key, after) > 0).sort((x, y) => compareKeys(x.key, y.key));
            pageTags.push(...all.slice(0, pageSize));
            return done(false);
        }

        const overlayPassing = await passing([...placed.keys()].map(BigInt));
        const overlay = [...placed].filter(([t, e]) => overlayPassing.has(t) && (!after || compareKeys(e.key, after) > 0))
            .map(([t, e]) => ({ id: BigInt(t), ...e }))
            .sort((x, y) => compareKeys(x.key, y.key));
        /** @type {{ id: bigint, key: OverlayKey, due: string | null }[]} */
        const rows = [];
        if (after?.due && after.g === -1 && !placed.has(after.due)) {
            const due = BigInt(after.due);
            const [pos] = await this.store.tagPositions(base, [{ id: due }]);
            if (pos && pos.equals(after.pos) && (await passing([due])).has(after.due)) rows.push({ id: due, key: { pos, g: 0, i: 0 }, due: null });
        }
        /** @type {Buffer | null | undefined} */
        let rowAfter = after ? after.pos : undefined;
        let capped = false;
        let next = 0;
        while (pageTags.length < pageSize) {
            if (rows.length === 0 && rowAfter !== null && !capped) {
                const page = await this.store.tagPage({ ...filters, limit: pageSize - pageTags.length + 1, cap: WORK_CAP, ...(rowAfter ? { after: rowAfter } : {}) });
                const free = page.ids.filter((/** @type {bigint} */ id) => !placed.has(String(id)));
                const pos = free.length > 0 ? await this.store.tagPositions(base, free.map((/** @type {bigint} */ id) => ({ id }))) : [];
                free.forEach((/** @type {bigint} */ id, /** @type {number} */ n) => rows.push({ id, key: { pos: pos[n], g: 0, i: 0 }, due: null }));
                rowAfter = page.cursor ?? null;
                if (page.more) capped = true;
                if (rows.length === 0 && rowAfter !== null && !capped) continue;
            }
            const row = rows[0];
            const item = overlay[next];
            if (capped && rows.length === 0) {
                const stop = { pos: /** @type {Buffer} */ (rowAfter), g: 0, i: 0 };
                while (overlay[next] && compareKeys(overlay[next].key, stop) < 0 && pageTags.length < pageSize) pageTags.push(overlay[next++]);
                if (pageTags.length < pageSize) return this.overlayResult(params, [...pageTags, { id: -1n, key: stop, due: null }], baseTag, true, true);
                return done(false);
            }
            if (!row && !item) return done(false);
            if (row && (!item || compareKeys(row.key, item.key) < 0)) pageTags.push(/** @type {any} */ (rows.shift()));
            else {
                pageTags.push(item);
                next++;
            }
        }
        return done(false);
    }

    /**
     * @param {Parameters<LibraryTags['query']>[0]} params
     * @param {{ id: bigint, key: OverlayKey, due: string | null }[]} reached
     * @param {number} baseTag
     * @param {boolean} more
     * @param {boolean} withCursor
     */
    async overlayResult(params, reached, baseTag, more, withCursor) {
        const listedIds = reached.filter(e => e.id !== -1n).map(e => e.id);
        const rows = /** @type {Record<string, unknown>[]} */ ((await this.definitions(listedIds)).filter(d => d !== null));
        const last = reached[reached.length - 1];
        const cursor = withCursor && last ? encodeCursor({ base: baseTag, ...last.key, due: last.due }) : null;
        const result = { rows, cursor, more };
        if (!params.counts) return result;
        return { ...result, ...(await this.counts(listedIds, rows.map(r => /** @type {string} */ (r.id)))) };
    }

    /**
     * @param {string} id
     * @param {string} name
     * @param {boolean} byName
     * @returns {Promise<{ existing: TagStatus & { key: string } | null, deleted: boolean }>}
     */
    async definitionTarget(id, name, byName) {
        const [status] = await this.status([id]);
        if (status?.state === 'live') return { existing: { ...status, key: id }, deleted: false };
        const deleted = status?.state === 'deleted';
        if (!byName) return { existing: null, deleted };
        const [found] = await this.store.tagByNames([name]);
        if (found === null) return { existing: null, deleted };
        const [key] = await this.tagKeys([found]);
        return { existing: { id: found, state: 'live', key: /** @type {string} */ (key) }, deleted };
    }

    /**
     * @template {{ name?: unknown }} T
     * @param {T[]} tags
     * @returns {T[]}
     */
    static creationOrder(tags) {
        const ordered = tags.filter(t => Object.hasOwn(t, 'sort_order'));
        const orderless = tags.filter(t => !Object.hasOwn(t, 'sort_order'));
        const key = (/** @type {T} */ t) => (typeof t.name === 'string' ? tagNameKey(t.name) : '');
        orderless.sort((a, b) => compareNameKeys(key(a), key(b)));
        return [...ordered, ...orderless];
    }

    /**
     * @template T
     * @param {T[]} sequence
     * @param {(item: T, batch: { next: number, settled: boolean }) => Promise<{ tag: Record<string, unknown> & { id: string }, names: string[], queue?: unknown, bump: number | null } | null>} decide
     */
    async writeDefinitions(sequence, decide) {
        for (let i = 0; i < sequence.length; i += IMPORT_BATCH) {
            if (i > 0) await delay(IMPORT_PAUSE_MS);
            await this.lane(async () => {
                const settled = await this.settled();
                let seq = settled ? 0 : await this.nextSeq();
                const batch = { next: await this.nextOrder(), settled };
                /** @type {object[]} */
                let records = [];
                const touched = new Set();
                for (const item of sequence.slice(i, i + IMPORT_BATCH)) {
                    const { id, name } = /** @type {{ id?: unknown, name?: unknown }} */ (item);
                    const nameKey = typeof name === 'string' ? tagNameKey(name) : '';
                    if (records.length > 0 && (touched.has(`id:${id}`) || touched.has(`name:${nameKey}`))) {
                        await this.store.commit(records);
                        records = [];
                        touched.clear();
                    }
                    const write = await decide(item, batch);
                    if (!write) continue;
                    const { id: entity, records: own } = await this.lib.tagRecords(write.tag);
                    records.push(...own);
                    if (!settled && Object.hasOwn(write, 'queue')) records.push(queueRecord(seq++, entity, { value: write.queue }));
                    if (write.bump !== null && write.bump >= batch.next) batch.next = write.bump + 1;
                    touched.add(`id:${write.tag.id}`);
                    for (const n of write.names) touched.add(`name:${n}`);
                }
                if (records.length > 0) await this.store.commit(records);
            });
        }
    }

    /**
     * `tagUses`: each character's switched uses, by tag id as in `tags`; with `overwrite` false a switch the
     * character already has stays.
     * @param {{ tags: unknown[], tagMap: Record<string, unknown>, overwrite: boolean, tagUses?: Record<string, unknown> }} backup
     */
    async restore({ tags, tagMap, overwrite, tagUses = {} }) {
        const definitions = {
            createdTagIds: /** @type {string[]} */ ([]),
            updatedTagIds: /** @type {string[]} */ ([]),
            invalidTags: /** @type {string[]} */ ([]),
            keptTags: /** @type {{ id: string, name: string, existingId: string }[]} */ ([]),
            namesTaken: /** @type {{ id: string, name: string }[]} */ ([]),
            unreadableTags: /** @type {{ id: string, name: string }[]} */ ([]),
        };
        /** @type {Map<string, string>} */
        const actualIds = new Map();
        /** @type {(Record<string, unknown> & { id: string, name: string })[]} */
        const valid = [];
        for (const raw of tags) {
            const tag = /** @type {any} */ (raw);
            if (!tag || typeof tag !== 'object' || Array.isArray(tag) || typeof tag.id !== 'string' || !tag.id || typeof tag.name !== 'string' || !tag.name) {
                definitions.invalidTags.push(String(JSON.stringify(raw)));
                continue;
            }
            valid.push(tag);
        }
        await this.writeDefinitions(LibraryTags.creationOrder(valid), async (source, batch) => {
            const { id, name } = source;
            const nameKey = tagNameKey(name);
            const { existing, deleted } = await this.definitionTarget(id, name, nameKey !== '');
            const orderOf = (/** @type {Record<string, unknown>} */ t) => (Object.hasOwn(t, 'sort_order') ? tagDerivedColumns(t).sortOrder : null);
            if (existing) {
                if (existing.key !== id) actualIds.set(id, existing.key);
                if (!overwrite) {
                    definitions.keptTags.push({ id, name, existingId: existing.key });
                    return null;
                }
                const [old] = await this.definitions([existing.id]);
                /** @type {Record<string, unknown>} */
                const patch = { ...source };
                delete patch.id;
                delete patch.thing;
                const oldKey = typeof old?.name === 'string' ? tagNameKey(old.name) : '';
                if (existing.key === id && oldKey !== nameKey) {
                    const [holder] = await this.store.tagByNames([name]);
                    if (holder !== null && holder !== existing.id) {
                        delete patch.name;
                        definitions.namesTaken.push({ id, name });
                    }
                }
                const queued = Object.hasOwn(patch, 'sort_order') && !batch.settled;
                const { sort_order: patchedOrder, ...rest } = patch;
                const merged = { ...old, ...(queued ? rest : patch), id: existing.key };
                const [entity] = await this.lib.entities([existing.id], { fields: [NAME_STYLE_FIELD, ...TAG_COLOR_FIELDS], lists: [] });
                if (JSON.stringify(withoutTagColors(merged)) !== JSON.stringify(old) || tagNameStyleForWrite(entity, merged).changed) definitions.updatedTagIds.push(existing.key);
                const names = [oldKey, typeof merged.name === 'string' ? tagNameKey(merged.name) : ''];
                return { tag: merged, names, ...(queued ? { queue: patchedOrder } : {}), bump: orderOf(patch) };
            }
            const newId = deleted ? crypto.randomUUID() : id;
            if (newId !== id) actualIds.set(id, newId);
            const tag = { ...source, id: newId };
            const own = Object.hasOwn(tag, 'sort_order');
            if (!own) tag.sort_order = batch.next;
            definitions.createdTagIds.push(newId);
            return { tag, names: [nameKey], ...(own ? { queue: tag.sort_order } : {}), bump: orderOf(tag) };
        });
        /** @type {{ key: string, value: string }[]} */
        const invalidKeys = [];
        /** @type {Record<string, string[]>} */
        const toAssign = {};
        /** @type {Map<string, unknown[]>} */
        const notTagIds = new Map();
        for (const [key, value] of Object.entries(tagMap)) {
            if (!Array.isArray(value)) {
                invalidKeys.push({ key, value: String(JSON.stringify(value)) });
                continue;
            }
            const tagIds = [];
            const others = [];
            for (const tagId of value) {
                if (typeof tagId === 'string' && tagId !== '') tagIds.push(actualIds.get(tagId) ?? tagId);
                else others.push(tagId);
            }
            if (others.length > 0) notTagIds.set(key, others);
            if (tagIds.length > 0 || others.length > 0) toAssign[key] = tagIds;
        }
        const assigned = await this.assignMap(toAssign, 'tag backup restore');
        await this.restoreUses(tagUses, actualIds, overwrite);
        const missing = new Set(assigned.droppedKeys);
        /** @type {Map<string, unknown[]>} */
        const undefinedByKey = new Map(assigned.undefinedTagIds.map(u => [u.key, /** @type {unknown[]} */ (u.tagIds)]));
        for (const [key, others] of notTagIds) {
            if (!missing.has(key)) undefinedByKey.set(key, [...(undefinedByKey.get(key) ?? []), ...others]);
        }
        return {
            ...definitions,
            invalidKeys,
            missingKeys: assigned.droppedKeys,
            undefinedTagIds: [...undefinedByKey].map(([key, tagIds]) => ({ key, tagIds })),
            deletedTagIds: assigned.notAssigned,
            failedKeys: [],
        };
    }

    /**
     * @param {Record<string, unknown>} tagUses by character, `{ [tag id]: boolean }`
     * @param {Map<string, string>} actualIds backup tag id to the id it was restored as
     * @param {boolean} overwrite
     */
    async restoreUses(tagUses, actualIds, overwrite) {
        for (const [key, value] of Object.entries(tagUses)) {
            if (tagEntityTypeOf(key) !== 'character' || !value || typeof value !== 'object' || Array.isArray(value)) continue;
            const wanted = Object.entries(value).flatMap(([id, isPublic]) => (typeof isPublic === 'boolean' ? [[actualIds.get(id) ?? id, isPublic]] : []));
            const statuses = await this.status(wanted.map(([id]) => /** @type {string} */ (id)));
            const own = overwrite ? {} : (await this.useOverrides([key]))[key] ?? {};
            for (const [n, [id, isPublic]] of wanted.entries()) {
                const st = statuses[n];
                const target = st?.state === 'deleted' ? st.into : st ? id : undefined;
                if (typeof target !== 'string' || Object.hasOwn(own, target)) continue;
                await this.setUse(key, target, /** @type {boolean} */ (isPublic));
            }
        }
    }

    /**
     * @param {Record<string, unknown>} tagMap
     * @param {string} label
     * @returns {Promise<{ droppedKeys: string[], undefinedTagIds: { key: string, tagIds: string[] }[], notAssigned: { key: string, tagIds: string[] }[] }>}
     */
    async assignMap(tagMap, label) {
        /** @type {string[]} */
        const droppedKeys = [];
        /** @type {{ key: string, tagIds: string[] }[]} */
        const undefinedTagIds = [];
        /** @type {{ key: string, tagIds: string[] }[]} */
        const notAssigned = [];
        const entries = Object.entries(tagMap);
        for (let i = 0; i < entries.length; i += IMPORT_BATCH) {
            if (i > 0) await delay(IMPORT_PAUSE_MS);
            const batch = entries.slice(i, i + IMPORT_BATCH).filter(([key, value]) => {
                if (Array.isArray(value)) return true;
                console.warn(`[library-engine-tags] ${label}: tag_map[${key}] is not a list, skipped: ${JSON.stringify(value)}`);
                return false;
            });
            const keys = batch.map(([key]) => key).filter(key => tagEntityTypeOf(key) !== null);
            await this.withEntities(keys, async (entities) => {
                const byKey = new Map(keys.map((k, n) => [k, entities[n]]));
                const carriedByKey = await this.tagIdsFor(keys.filter(k => tagEntityTypeOf(k) === 'character'));
                const tagKeys = [...new Set(batch.flatMap(([, ids]) => /** @type {string[]} */ (ids)))];
                const statuses = await this.status(tagKeys);
                const targets = [...new Set(statuses.flatMap(st => (st?.state === 'deleted' && st.into !== undefined ? [st.into] : [])))];
                const targetStatus = new Map((await this.status(targets)).map((st, n) => [targets[n], st]));
                /** @type {Map<string, { id: bigint, key: string } | 'deleted' | 'undefined'>} */
                const resolved = new Map();
                tagKeys.forEach((k, n) => {
                    const st = statuses[n];
                    if (st?.state === 'live') resolved.set(k, { id: st.id, key: k });
                    else if (st?.state === 'deleted' && st.into === undefined) resolved.set(k, 'deleted');
                    else if (st?.state === 'deleted') {
                        const t = targetStatus.get(/** @type {string} */ (st.into));
                        resolved.set(k, t?.state === 'live' ? { id: t.id, key: /** @type {string} */ (st.into) } : 'undefined');
                    } else resolved.set(k, 'undefined');
                });
                const records = [];
                for (const [key, ids] of batch) {
                    const entity = byKey.get(key);
                    if (!entity) {
                        droppedKeys.push(key);
                        continue;
                    }
                    const dropped = [];
                    const missing = new Set();
                    const assign = new Map();
                    for (const k of /** @type {string[]} */ (ids)) {
                        const r = resolved.get(k);
                        if (r === 'deleted') dropped.push(k);
                        else if (r === 'undefined') missing.add(k);
                        else if (r) assign.set(r.key, r.id);
                    }
                    if (dropped.length > 0) {
                        notAssigned.push({ key, tagIds: dropped });
                        console.warn(`[library-engine-tags] Not assigned to ${key}: tag(s) deleted with no merge target: ${dropped.join(', ')}`);
                    }
                    if (missing.size > 0) undefinedTagIds.push({ key, tagIds: [...missing] });
                    const added = this.addRecords(entity, [...assign.values()]);
                    records.push(...added);
                    if (added.length > 0 && tagEntityTypeOf(key) === 'character') {
                        const state = await this.tagState(entity, carriedByKey[key] ?? []);
                        for (const k of assign.keys()) if (!state.order.includes(k)) state.order.push(k);
                        if (!sameState(state, state.stored)) records.push(...stateRecords(entity, state));
                    }
                }
                if (records.length > 0) await this.store.commit(records);
            });
        }
        return { droppedKeys, undefinedTagIds, notAssigned };
    }

    /**
     * @param {import('./users.js').UserDirectoryList} directories
     */
    async importSettingsTags(directories) {
        const [done] = await this.store.meta([TAG_META.settingsImported]);
        if (done !== null) return;
        let sourceLeft = false;
        const seedCheck = { tagsKey: false, unreadable: /** @type {string[]} */ ([]) };
        const legacyPath = legacySettingsPath(directories);
        const legacy = readSettingsTagsSource(legacyPath);
        if (!('missing' in legacy)) {
            sourceLeft = true;
            const label = `settings tags import (${legacyPath})`;
            if ('error' in legacy) {
                seedCheck.unreadable.push(legacyPath);
                console.error(`[library-engine-tags] ${label}: cannot read ${legacyPath}, skipped, retrying next boot: ${legacy.error}`);
            } else if (!legacy.value || typeof legacy.value !== 'object' || Array.isArray(legacy.value)) {
                console.warn(`[library-engine-tags] ${label}: ${legacyPath} is not an object, skipped`);
            } else {
                if (Object.hasOwn(legacy.value, 'tags')) seedCheck.tagsKey = true;
                await this.importSettingsSource(label, /** @type {object} */ (legacy.value));
            }
        }
        const dir = settingsDirPath(directories);
        const keyFiles = [path.join(dir, 'tags.json'), path.join(dir, 'tag_map.json')].map(filePath => ({ filePath, contents: readSettingsTagsSource(filePath) }));
        const present = keyFiles.filter(file => !('missing' in file.contents));
        if (!('missing' in keyFiles[0].contents)) seedCheck.tagsKey = true;
        if (present.length > 0) {
            const label = `settings tags import (${present.map(file => file.filePath).join(' + ')})`;
            const unreadable = present.filter(file => 'error' in file.contents);
            if (unreadable.length > 0) {
                sourceLeft = true;
                seedCheck.unreadable.push(...unreadable.map(file => file.filePath));
                for (const file of unreadable) {
                    console.error(`[library-engine-tags] ${label}: cannot read ${file.filePath}, key files skipped, retrying next boot: ${/** @type {{ error: string }} */ (file.contents).error}`);
                }
            } else {
                /** @type {{ tags?: unknown, tag_map?: unknown }} */
                const source = {};
                const [tagsFile, tagMapFile] = keyFiles;
                if ('value' in tagsFile.contents) source.tags = tagsFile.contents.value;
                if ('value' in tagMapFile.contents) source.tag_map = tagMapFile.contents.value;
                await this.importSettingsSource(label, source);
                for (const file of present) {
                    if (!moveImportedSettingsFile(file.filePath, /** @type {{ text: string }} */ (file.contents).text)) sourceLeft = true;
                }
            }
        }
        await this.seedDefaultTagsIfPending(seedCheck);
        if (!sourceLeft) {
            await this.store.commit([{ kind: 'metaValue', key: TAG_META.settingsImported, json: JSON.stringify(Date.now()) }]);
            if ([legacyPath, ...keyFiles.map(file => file.filePath)].some(filePath => fs.existsSync(filePath))) await this.restartSettingsImport();
        }
    }

    async restartSettingsImport() {
        await this.store.commit([{ kind: 'metaValue', key: TAG_META.settingsImported }]);
    }

    async markSeedPending() {
        await this.store.commit([{ kind: 'metaValue', key: TAG_META.seedPending, json: 'true' }]);
    }

    /**
     * @param {string} label
     * @param {{ tags?: unknown, tag_map?: unknown }} source
     */
    async importSettingsSource(label, source) {
        if (Object.hasOwn(source, 'tags')) {
            if (Array.isArray(source.tags)) {
                /** @type {string[]} */
                const skipped = [];
                /** @type {Record<string, unknown>[]} */
                const valid = [];
                for (const raw of source.tags) {
                    const tag = /** @type {any} */ (raw);
                    if (!tag || typeof tag !== 'object' || Array.isArray(tag) || typeof tag.id !== 'string' || !tag.id) skipped.push(`  ${JSON.stringify(raw)}: not a tag with a non-empty string id`);
                    else valid.push(tag);
                }
                const created = new Set();
                await this.writeDefinitions(LibraryTags.creationOrder(valid), async (source, batch) => {
                    const id = /** @type {string} */ (source.id);
                    const [status] = await this.status([id]);
                    if (status?.state === 'deleted') {
                        skipped.push(`  ${id}: deleted`);
                        return null;
                    }
                    if (status?.state === 'live' || created.has(id)) {
                        skipped.push(`  ${id}: already exists`);
                        return null;
                    }
                    created.add(id);
                    const tag = /** @type {Record<string, unknown> & { id: string }} */ ({ ...source });
                    const own = Object.hasOwn(tag, 'sort_order');
                    if (!own) tag.sort_order = batch.next;
                    return { tag, names: [], ...(own ? { queue: tag.sort_order } : {}), bump: tagDerivedColumns(tag).sortOrder };
                });
                if (skipped.length > 0) console.warn(`[library-engine-tags] ${label}: ${skipped.length} tag(s) skipped:\n${skipped.join('\n')}`);
            } else {
                console.warn(`[library-engine-tags] ${label}: tags is not a list, skipped: ${JSON.stringify(source.tags)}`);
            }
        }
        if (!Object.hasOwn(source, 'tag_map')) return;
        const tagMap = source.tag_map;
        if (!tagMap || typeof tagMap !== 'object' || Array.isArray(tagMap)) {
            console.warn(`[library-engine-tags] ${label}: tag_map is not an object, skipped: ${JSON.stringify(tagMap)}`);
            return;
        }
        const imported = await this.assignMap(/** @type {Record<string, unknown>} */ (tagMap), label);
        if (imported.droppedKeys.length > 0) {
            console.warn(`[library-engine-tags] ${label}: ${imported.droppedKeys.length} tag_map key(s) match no character or group, skipped: ${imported.droppedKeys.join(', ')}`);
        }
        if (imported.undefinedTagIds.length > 0) {
            console.warn(`[library-engine-tags] ${label}: undefined tag ids, not assigned:\n${imported.undefinedTagIds.map(u => `  ${u.key}: ${u.tagIds.join(', ')}`).join('\n')}`);
        }
    }

    /**
     * @param {{ tagsKey: boolean, unreadable: string[] }} settings
     */
    async seedDefaultTagsIfPending(settings) {
        await this.lane(async () => {
            const [pending] = await this.store.meta([TAG_META.seedPending]);
            if (pending === null) return;
            const records = [{ kind: 'metaValue', key: TAG_META.seedPending }];
            if (!settings.tagsKey && settings.unreadable.length === 0) {
                let next = await this.nextOrder();
                for (const tag of LibraryTags.creationOrder(DEFAULT_TAG_NAMES.map(name => ({ id: crypto.randomUUID(), name, create_date: Date.now() })))) {
                    records.push(...(await this.lib.tagRecords({ ...tag, sort_order: next++ })).records);
                }
            }
            await this.store.commit(records);
            if (settings.unreadable.length > 0) {
                console.warn(`[library-engine-tags] new store: default tags not added, unreadable settings files: ${settings.unreadable.join(', ')}`);
            }
        });
    }

    /**
     * @returns {AsyncGenerator<Record<string, unknown>[], void, undefined>}
     */
    async* backupDefinitions() {
        /** @type {Buffer | undefined} */
        let after;
        for (;;) {
            const page = await this.store.tagPage({ sort: TAG_SORTS.alphabetical, limit: BACKUP_BATCH, cap: Number.MAX_SAFE_INTEGER, ...(after ? { after } : {}) });
            const batch = (await this.definitions(page.ids)).flatMap(d => {
                if (d === null) return [];
                const kept = { ...d };
                delete kept.thing;
                return [kept];
            });
            if (batch.length > 0) yield /** @type {Record<string, unknown>[]} */ (batch);
            if (!page.cursor) return;
            after = page.cursor;
        }
    }

    /**
     * Each character's or group's tags; a character's in assignment order, with its switched uses.
     * @returns {AsyncGenerator<{ key: string, tagIds: string[], uses?: Record<string, boolean> }[], void, undefined>}
     */
    async* backupAssignments() {
        /** @type {bigint | number} */
        let from = 0;
        for (;;) {
            const page = await this.store.tagAssignments(from, BACKUP_BATCH);
            const entries = /** @type {{ entity: bigint, tags: bigint[] }[]} */ (page.entries).filter(e => e.tags.length > 0);
            const keys = entries.length > 0 ? await this.store.libraryKeys(entries.map(e => e.entity)) : [];
            const allTags = [...new Set(entries.flatMap(e => e.tags))];
            const tagKeys = new Map();
            (await this.tagKeys(allTags)).forEach((k, i) => tagKeys.set(allTags[i], k));
            const batch = entries.flatMap((e, i) => (keys[i] === null ? [] : [{ key: keys[i].key, tagIds: e.tags.map(t => tagKeys.get(t)).filter(k => k !== null) }]));
            const characters = entries.flatMap((e, i) => (keys[i]?.type === TYPE.character ? [{ id: e.entity, at: batch.findIndex(b => b.key === keys[i].key) }] : []));
            const stored = await this.lib.entities(characters.map(c => c.id), { fields: [TAG_USES_FIELD, TAG_ORDER_FIELD], lists: [] });
            for (const [n, { at }] of characters.entries()) {
                if (at < 0 || !stored[n]) continue;
                const { uses, order } = await this.tagState(stored[n], batch[at].tagIds);
                batch[at] = { ...batch[at], tagIds: order, ...(Object.keys(uses).length > 0 ? { uses } : {}) };
            }
            if (batch.length > 0) yield batch;
            if (page.next === undefined) return;
            from = page.next;
        }
    }
}
