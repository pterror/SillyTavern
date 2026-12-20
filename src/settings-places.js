import { CHAT_STATEMENTS, FIELD, STATEMENT_PREFIX, TYPE, chatStatementsAt } from './library-codes.js';
import { basedOn, historyWrites } from './entity-values.js';
import { GROUP_LIST, groupObject } from './library-engine.js';
import { changed } from './settings-cascade.js';

/** `Statement[]` field on a tab view, device, or world book. */
export const PLACE_FIELD = `${STATEMENT_PREFIX}settings`;

/** Prefix of per-bookmark `Statement[]` fields (`${BOOKMARK_FIELD}<bookmark id>`) on the tree's bookmark settings. */
export const BOOKMARK_FIELD = `${STATEMENT_PREFIX}settings:`;

/** Device record fields. `deleted`: deletion time; a deleted device's statements are ignored until restored. */
export const DEVICE_FIELDS = Object.freeze({ name: 'device:name', mobile: 'device:mobile', seen: 'device:seen', deleted: 'device:deleted' });

const DEVICES_PAGE = 500;

const WORLD_INFO = 'world_info';
const GROUP_PLACE = 'group:';
const LINK = '\u0001';

/**
 * Inputs for `readPlaces`. `line`: tree and current message; `avatar`: speaking character; `groupId`: the chat's group.
 * @typedef {object} PlaceContext
 * @property {string | null} [session]
 * @property {string | null} [device]
 * @property {{ tree: bigint, at: bigint | null } | null} [line]
 * @property {string | null} [avatar]
 * @property {string | null} [groupId]
 * @property {bigint | null} [world] world of the subject (an entry or world) when not the chat's or character's
 */

/**
 * @typedef {import('./settings-cascade.js').Place} Place
 * @typedef {import('./settings-cascade.js').Statement} Statement
 * @typedef {{ lib: import('./library-engine.js').LibraryEngine, chats: import('./chat-engine.js').ChatEngine }} Stores
 */

/**
 * @param {string | undefined} json
 * @returns {{ statements?: Statement[] }}
 */
function statementsOf(json) {
    const parsed = json === undefined ? null : JSON.parse(json);
    return Array.isArray(parsed) && parsed.length ? { statements: parsed } : {};
}

/**
 * @param {import('./entity-values.js').StoredEntity | null} entity
 * @param {string} field
 */
function jsonOf(entity, field) {
    return entity?.values.find(v => v.field === field)?.json;
}

/**
 * Statements along the line's path, nearest message first, then the root's. Reads the path only if some message on it
 * has statements.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ tree: bigint, at: bigint | null }} line
 * @param {{ field: string, json: string }[]} state chat state at the line
 * @returns {Promise<{ statements?: Statement[] }>}
 */
async function chatStatements(chats, line, state) {
    /** @type {Statement[]} */
    let root = [];
    /** @type {Map<string, Statement[]>} */
    const own = new Map();
    const list = (/** @type {string} */ json) => {
        const parsed = JSON.parse(json);
        return Array.isArray(parsed) ? parsed : [];
    };
    for (const e of state) {
        if (e.field === CHAT_STATEMENTS) root = list(e.json);
        else if (e.field.startsWith(`${CHAT_STATEMENTS}:`)) own.set(e.field.slice(CHAT_STATEMENTS.length + 1), list(e.json));
    }
    const path = own.size && line.at !== null ? /** @type {bigint[]} */ (await chats.store.chatQuery('path', { tree: line.tree, at: line.at })) : [];
    const statements = [...[...path].reverse().flatMap(message => own.get(String(message)) ?? []), ...root];
    return statements.length ? { statements } : {};
}

/**
 * @param {{ field: string, json: string }[]} state
 * @returns {bigint | null}
 */
function chatWorld(state) {
    const link = state.find(e => e.field === WORLD_INFO)?.json;
    if (!link?.startsWith(LINK)) return null;
    return BigInt(link.slice(1).split(' ')[0]);
}

/**
 * All non-user places, closest first within each level. Uses a constant number of store reads: tab view, device, chat
 * state, pinned bookmarks on the path and their statements, the card, groups with statements, and the world book.
 * @param {Stores} stores
 * @param {{ statements: Record<string, any> }} model user settings model; holds character and group statements
 * @param {PlaceContext} context
 * @returns {Promise<Place[]>}
 */
export async function readPlaces({ lib, chats }, model, context) {
    const { session = null, device = null, line = null, avatar = null, groupId = null, world: subjectWorld = null } = context;
    const [tab, deviceEntity, state, bookmarks] = await Promise.all([
        session && session !== 'none' ? lib.entity(TYPE.tabView, session) : null,
        device ? lib.entity(TYPE.device, device) : null,
        line ? chats.store.chatQuery('state', { tree: line.tree, ...(line.at === null ? {} : { at: line.at }) }) : [],
        line ? bookmarkPlaces({ lib, chats }, line) : [],
    ]);
    /** @type {Place[]} */
    const places = [];
    if (tab) places.push({ level: 'tab', id: session ?? undefined, ...statementsOf(jsonOf(tab, PLACE_FIELD)) });
    if (line) places.push({ level: 'chat', id: String(line.tree), ...(await chatStatements(chats, line, state)) });
    places.push(...bookmarks);
    const levels = model.statements.levels ?? {};
    const [card] = avatar ? await lib.entities(await lib.ids(TYPE.character, [avatar]), { fields: [FIELD.name], lists: [] }) : [null];
    const characterId = avatar ? `character:${avatar}` : null;
    if (characterId && levels[characterId]) places.push({ level: 'character', id: characterId, ...levels[characterId] });
    if (groupId) {
        for (const id of await groupsOf(lib, levels, groupId, avatar, card)) places.push({ level: 'character', id, ...levels[id] });
    }
    let world = subjectWorld ?? chatWorld(state);
    if (world === null && card?.link?.book) world = card.link.book;
    if (world !== null) {
        const [book] = await lib.entities([world]);
        if (book) places.push({ level: 'world', id: `book:${world}`, ...statementsOf(jsonOf(book, PLACE_FIELD)) });
    }
    if (deviceEntity && jsonOf(deviceEntity, DEVICE_FIELDS.deleted) === undefined) places.push({ level: 'device', id: device ?? undefined, ...statementsOf(jsonOf(deviceEntity, PLACE_FIELD)) });
    return places;
}

/**
 * Groups placed after the speaker on the character level, among groups with statements: the chat's group, then other
 * groups containing the speaker (by avatar, or by exact name for older upstream groups), in key order. One read of
 * the member lists.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {Record<string, any>} levels
 * @param {string} groupId
 * @param {string | null} avatar speaker
 * @param {import('./entity-values.js').StoredEntity | null} card speaker's card
 * @returns {Promise<string[]>}
 */
async function groupsOf(lib, levels, groupId, avatar, card) {
    const chatGroup = `${GROUP_PLACE}${groupId}`;
    const others = Object.keys(levels).filter(id => id.startsWith(GROUP_PLACE) && id !== chatGroup).sort();
    const stated = levels[chatGroup] ? [chatGroup] : [];
    if (!avatar || others.length === 0) return stated;
    const name = card?.values.find(v => v.field === FIELD.name)?.text;
    const keys = others.map(id => id.slice(GROUP_PLACE.length));
    const groups = await lib.entities(await lib.ids(TYPE.group, keys), { fields: [], lists: [GROUP_LIST.members, GROUP_LIST.disabled_members] });
    const isMember = (/** @type {unknown} */ m) => m === avatar || (name !== undefined && m === name);
    return [...stated, ...others.filter((_, i) => {
        const group = groups[i] ? groupObject(groups[i]) : null;
        return group !== null && [group.members, group.disabled_members].some(list => Array.isArray(list) && list.some(isMember));
    })];
}

/**
 * `readPlaces` for a request; the line is `tree`/`nodeId` if given, else the tab's own.
 * @param {Stores} stores
 * @param {{ statements: Record<string, any> }} model
 * @param {{ session?: string | null, device?: string | null, tree?: string | null, nodeId?: string | null, avatar?: string | null, groupId?: string | null, world?: bigint | null }} context
 * @returns {Promise<Place[]>}
 */
export async function placesFor(stores, model, context) {
    const { chats } = stores;
    let line = null;
    if (context.tree) {
        const [at] = context.nodeId ? await chats.messageIds([context.nodeId]) : [null];
        line = { tree: BigInt(context.tree), at: at ?? null };
    } else if (context.session && context.session !== 'none') {
        const pointer = await chats.pointer(context.session);
        const [at] = pointer?.at ? await chats.messageIds([pointer.at]) : [null];
        if (pointer) line = { tree: pointer.tree, at: at ?? null };
    }
    return readPlaces(stores, model, { session: context.session, device: context.device, line, avatar: context.avatar, groupId: context.groupId, world: context.world ?? null });
}

/**
 * Write target place. `level` uses settings level names (groups are `group`); `name`: device record name.
 * @typedef {{ level: string, id: string, name?: string }} StatingPlace
 */

/**
 * Non-user write targets, closest first: tab; chat and nearest pinned bookmark at or above the line's message; chat
 * owner (character or group); the world in `places`; device unless deleted. `line`: tree and message key for chat
 * statements. Reads the tab pointer, pinned bookmarks on the path, and the device.
 * @param {Stores} stores
 * @param {{ session?: string | null, device?: string | null, avatar?: string | null, groupId?: string | null, places: Place[] }} context
 *   `places`: as read for the tab
 * @returns {Promise<{ places: StatingPlace[], line: { tree: bigint, at: string | null } | null }>}
 */
export async function statingPlaces({ lib, chats }, { session = null, device = null, avatar = null, groupId = null, places }) {
    const tab = session && session !== 'none' ? session : null;
    const [pointer, deviceEntity] = await Promise.all([
        tab ? chats.pointer(tab) : null,
        device ? lib.entity(TYPE.device, device) : null,
    ]);
    /** @type {StatingPlace[]} */
    const stating = [];
    if (tab) stating.push({ level: 'tab', id: tab });
    const line = pointer ? { tree: pointer.tree, at: pointer.at ?? null } : null;
    if (line) {
        stating.push({ level: 'chat', id: String(line.tree) });
        const [at] = line.at ? await chats.messageIds([line.at]) : [null];
        const [bookmark] = await pinnedAbove(chats, { tree: line.tree, at: at ?? null });
        if (bookmark !== undefined) stating.push({ level: 'bookmarks', id: `bookmark:${bookmark}` });
    }
    if (avatar) stating.push({ level: 'character', id: `character:${avatar}` });
    else if (groupId) stating.push({ level: 'group', id: `${GROUP_PLACE}${groupId}` });
    const world = places.find(place => place.level === 'world');
    if (world?.id) stating.push({ level: 'world', id: world.id });
    if (device && jsonOf(deviceEntity, DEVICE_FIELDS.deleted) === undefined) {
        stating.push({ level: 'device', id: device, ...(deviceEntity ? { name: deviceRecord(deviceEntity).name } : {}) });
    }
    return { places: stating, line };
}

/**
 * Pinned bookmarks on the line's path (message included) and at the root, nearest first.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ tree: bigint, at: bigint | null }} line
 * @returns {Promise<bigint[]>}
 */
function pinnedAbove(chats, line) {
    return chats.store.chatQuery('pinnedAbove', { tree: line.tree, ...(line.at === null ? {} : { at: line.at }) });
}

/**
 * Places for `pinnedAbove` bookmarks that have statements, nearest first.
 * @param {Stores} stores
 * @param {{ tree: bigint, at: bigint | null }} line
 * @returns {Promise<Place[]>}
 */
async function bookmarkPlaces({ lib, chats }, line) {
    const [pinned, [marks]] = await Promise.all([pinnedAbove(chats, line), lib.ids(TYPE.bookmarkSettings, [String(line.tree)])]);
    if (marks === null || pinned.length === 0) return [];
    const fields = pinned.map(bookmark => `${BOOKMARK_FIELD}${bookmark}`);
    const [entity] = await lib.entities([marks], { fields, lists: [] });
    return pinned.flatMap((bookmark, i) => {
        const json = jsonOf(entity, fields[i]);
        return json === undefined ? [] : [{ level: 'bookmarks', id: `bookmark:${bookmark}`, ...statementsOf(json) }];
    });
}

/**
 * Cascade `PlaceChange` plus `unless`: skip the change if it returns true for the place's statements at write time.
 * @typedef {import('./settings-cascade.js').PlaceChange & { unless?: (statements: Statement[]) => boolean }} PlaceChange
 */

/**
 * @param {string} userAgent
 */
export function deviceRecordOf(userAgent) {
    const mobile = /Mobi|Android|iPhone|iPad/i.test(userAgent);
    const browser = [['Firefox', /Firefox\//], ['Edge', /Edg\//], ['Opera', /OPR\//], ['Chrome', /Chrome\//], ['Safari', /Safari\//]].find(([, re]) => /** @type {RegExp} */ (re).test(userAgent))?.[0] ?? 'Browser';
    const system = [['Android', /Android/], ['iOS', /iPhone|iPad/], ['Windows', /Windows/], ['macOS', /Mac OS X/], ['Linux', /Linux/]].find(([, re]) => /** @type {RegExp} */ (re).test(userAgent))?.[0];
    return { name: system ? `${browser} on ${system}` : String(browser), mobile };
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {number} type
 * @param {string} key
 * @param {string} field
 * @param {PlaceChange} change
 * @param {import('./world-info-engine.js').Actor | null} actor
 * @param {object} [options]
 * @param {(records: object[], id: bigint) => void} [options.created] adds a new entity's other records
 * @param {(entity: import('./entity-values.js').StoredEntity | null) => { statements?: Statement[] }} [options.read]
 *   reads the place's statements for `change.unless`; throws if the place can't hold statements
 * @returns {Promise<boolean>} false when `change.unless` held
 */
async function writeEntityPlace(lib, type, key, field, change, actor, { created, read = entity => statementsOf(jsonOf(entity, field)) } = {}) {
    return lib.serialized(type, key, async () => {
        const entity = await lib.entity(type, key);
        const { statements = [] } = read(entity);
        if (change.unless?.(statements)) return false;
        const was = jsonOf(entity, field);
        const next = changed(statementsOf(was).statements, change);
        const json = next.length ? JSON.stringify(next) : undefined;
        if (json === was) return true;
        /** @type {object[]} */
        const records = [];
        const stamp = await lib.stamper(actor, records);
        const writes = historyWrites(stamp);
        const id = entity ? entity.id : lib.nextId++;
        if (!entity) {
            records.push({ kind: 'entityCreate', entity: id, type, key, added: Date.now() });
            created?.(records, id);
        }
        const changes = json === undefined ? writes.delete(id, field) : writes.json(id, field, json, was);
        records.push(...basedOn(entity, changes));
        await lib.store.commit(records);
        return true;
    });
}

/**
 * Writes to any place except user, character, or group. `change.unless` is honored for tab, device, world, and
 * bookmark places.
 * @param {Stores} stores
 * @param {{ level: string, id?: string }} place
 * @param {PlaceChange} change
 * @param {{ actor: import('./world-info-engine.js').Actor | null, line?: { tree: bigint, at: string | null } | null, userAgent?: string }} options
 *   line: tree and message key for chat statements
 */
export async function writePlace({ lib, chats }, place, change, { actor, line = null, userAgent = '' }) {
    const id = place.id ?? '';
    if (place.level === 'tab') return writeEntityPlace(lib, TYPE.tabView, id, PLACE_FIELD, change, actor);
    if (place.level === 'device') {
        const record = deviceRecordOf(userAgent);
        return writeEntityPlace(lib, TYPE.device, id, PLACE_FIELD, change, actor, {
            read: (entity) => {
                if (jsonOf(entity, DEVICE_FIELDS.deleted) !== undefined) throw new Error(`device ${id} is deleted`);
                return statementsOf(jsonOf(entity, PLACE_FIELD));
            },
            created: (records, entity) => {
                records.push(
                    { kind: 'jsonValue', entity, field: DEVICE_FIELDS.name, json: JSON.stringify(record.name) },
                    { kind: 'jsonValue', entity, field: DEVICE_FIELDS.mobile, json: JSON.stringify(record.mobile) },
                    { kind: 'jsonValue', entity, field: DEVICE_FIELDS.seen, json: JSON.stringify(Date.now()) },
                );
            },
        });
    }
    if (place.level === 'world') {
        const [book] = await lib.entities([BigInt(id.slice('book:'.length))]);
        if (!book) throw new Error(`no world ${id}`);
        return writeEntityPlace(lib, TYPE.book, book.key, PLACE_FIELD, change, actor);
    }
    if (place.level === 'bookmarks') {
        if (!line) throw new Error('bookmark statement requires line');
        return writeEntityPlace(lib, TYPE.bookmarkSettings, String(line.tree), `${BOOKMARK_FIELD}${id.slice('bookmark:'.length)}`, change, actor);
    }
    if (place.level === 'chat') {
        if (!line) throw new Error('chat statement requires line');
        if (change.unless) throw new Error('chat statements do not support unless');
        const [message] = line.at === null ? [null] : await chats.messageIds([line.at]);
        if (message === null && line.at !== null) throw new Error(`no message ${line.at}`);
        const key = message === null ? CHAT_STATEMENTS : chatStatementsAt(message);
        const edit = (/** @type {Record<string, unknown>} */ state) => {
            const next = changed(Array.isArray(state[key]) ? /** @type {Statement[]} */ (state[key]) : [], change);
            return next.length ? { set: { [key]: next } } : { unset: [key] };
        };
        const done = await chats.mergeMetadata({ tree: line.tree, at: line.at, set: {}, unset: [], actor: actor ?? { user: '', session: null }, edit });
        if (!done.ok) throw new Error(`chat statement failed: ${done.reason}`);
        return;
    }
    throw new Error(`writePlace: unsupported level ${place.level}`);
}

/**
 * Statement list a chat-level `writePlace` edits: the message's own, or the root's.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ tree: bigint, at: string | null }} line tree and message key
 * @returns {Promise<Statement[]>}
 */
export async function chatListAt(chats, line) {
    const [message] = line.at === null ? [null] : await chats.messageIds([line.at]);
    const key = message === null || message === undefined ? CHAT_STATEMENTS : chatStatementsAt(message);
    /** @type {{ field: string, json: string }[]} */
    const state = await chats.store.chatQuery('state', { tree: line.tree, ...(message === null || message === undefined ? {} : { at: message }) });
    const json = state.find(e => e.field === key)?.json;
    const parsed = json === undefined ? [] : JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
}

/**
 * Copies `from`'s tab statements to `to` in one change, if `to` has none.
 * @param {Stores} stores
 * @param {string} from source session
 * @param {string} to target session
 * @param {import('./world-info-engine.js').Actor | null} actor
 * @param {{ keep?: (statement: import('./settings-cascade.js').Statement) => boolean }} [options] `keep`: filter;
 *   default copies all
 * @returns {Promise<boolean>} false if `to` already has statements or `from` has none
 */
export async function copyTabStatements(stores, from, to, actor, { keep = () => true } = {}) {
    const { statements: stated = [] } = statementsOf(jsonOf(await stores.lib.entity(TYPE.tabView, from), PLACE_FIELD));
    const statements = stated.filter(keep);
    if (!statements.length) return false;
    let took = false;
    await writePlace(stores, { level: 'tab', id: to }, {
        put: statements,
        unless: (stated) => {
            took = stated.length === 0;
            return !took;
        },
    }, { actor });
    return took;
}

/**
 * No-op if the device has no record.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} device
 * @param {string} userAgent
 */
export async function deviceSeen(lib, device, userAgent) {
    return lib.serialized(TYPE.device, device, async () => {
        const entity = await lib.entity(TYPE.device, device);
        if (!entity) return;
        const { mobile } = deviceRecordOf(userAgent);
        /** @type {object[]} */
        const records = [{ kind: 'jsonValue', entity: entity.id, field: DEVICE_FIELDS.seen, json: JSON.stringify(Date.now()) }];
        if (jsonOf(entity, DEVICE_FIELDS.mobile) !== JSON.stringify(mobile)) records.push({ kind: 'jsonValue', entity: entity.id, field: DEVICE_FIELDS.mobile, json: JSON.stringify(mobile) });
        await lib.store.commit(basedOn(entity, records));
    });
}

/**
 * @typedef {{ id: string, name: string, mobile: boolean, seen: number | null, deleted: number | null }} DeviceRecord
 */

/**
 * @param {import('./entity-values.js').StoredEntity} entity
 * @returns {DeviceRecord}
 */
export function deviceRecord(entity) {
    const read = (/** @type {string} */ field) => {
        const json = jsonOf(entity, field);
        return json === undefined ? undefined : JSON.parse(json);
    };
    const time = (/** @type {string} */ field) => (typeof read(field) === 'number' ? read(field) : null);
    return { id: entity.key, name: String(read(DEVICE_FIELDS.name) ?? ''), mobile: read(DEVICE_FIELDS.mobile) === true, seen: time(DEVICE_FIELDS.seen), deleted: time(DEVICE_FIELDS.deleted) };
}

/**
 * Includes deleted devices.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @returns {Promise<DeviceRecord[]>}
 */
export async function listDevices(lib) {
    /** @type {DeviceRecord[]} */
    const devices = [];
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(TYPE.device, after, DEVICES_PAGE);
        for (const entity of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) if (entity) devices.push(deviceRecord(entity));
        if (!more || entities.length === 0) return devices;
        after = entities[entities.length - 1].key;
    }
}

/**
 * Creates the device record if missing, as its first statement would.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} device
 * @param {string} userAgent
 */
export async function registerDevice(lib, device, userAgent) {
    return lib.serialized(TYPE.device, device, async () => {
        if (await lib.entity(TYPE.device, device)) return;
        const { name, mobile } = deviceRecordOf(userAgent);
        const entity = lib.nextId++;
        await lib.store.commit([
            { kind: 'entityCreate', entity, type: TYPE.device, key: device, added: Date.now() },
            { kind: 'jsonValue', entity, field: DEVICE_FIELDS.name, json: JSON.stringify(name) },
            { kind: 'jsonValue', entity, field: DEVICE_FIELDS.mobile, json: JSON.stringify(mobile) },
            { kind: 'jsonValue', entity, field: DEVICE_FIELDS.seen, json: JSON.stringify(Date.now()) },
        ]);
    });
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} device
 * @param {{ name?: string, deleted?: boolean }} change
 * @returns {Promise<boolean>} false when there is no such device
 */
export async function changeDevice(lib, device, change) {
    return lib.serialized(TYPE.device, device, async () => {
        const entity = await lib.entity(TYPE.device, device);
        if (!entity) return false;
        /** @type {object[]} */
        const records = [];
        if (change.name !== undefined) records.push({ kind: 'jsonValue', entity: entity.id, field: DEVICE_FIELDS.name, json: JSON.stringify(change.name) });
        const deleted = jsonOf(entity, DEVICE_FIELDS.deleted) !== undefined;
        if (change.deleted === true && !deleted) records.push({ kind: 'jsonValue', entity: entity.id, field: DEVICE_FIELDS.deleted, json: JSON.stringify(Date.now()) });
        if (change.deleted === false && deleted) records.push({ kind: 'valueDelete', entity: entity.id, field: DEVICE_FIELDS.deleted });
        if (records.length) await lib.store.commit(basedOn(entity, records));
        return true;
    });
}
