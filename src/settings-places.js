import { CHAT_SETTING, CHAT_STATEMENTS, FIELD, STATEMENT_PREFIX, TYPE } from './library-codes.js';
import { basedOn, historyWrites } from './entity-values.js';
import { GROUP_LIST, groupObject } from './library-engine.js';
import { changed, singleOf, singles } from './settings-cascade.js';

/** On a tab's view, a device and a world's book: the statements made there, `Statement[]`. */
export const PLACE_FIELD = `${STATEMENT_PREFIX}settings`;

/** On a tree's bookmark settings (keyed by the tree's id), followed by a bookmark's id: the bookmark's `Statement[]`. */
export const BOOKMARK_FIELD = `${STATEMENT_PREFIX}settings:`;

/** A device's record. `deleted`: when the user deleted it; a deleted device states nothing until it is restored. */
export const DEVICE_FIELDS = Object.freeze({ name: 'device:name', mobile: 'device:mobile', seen: 'device:seen', deleted: 'device:deleted' });

const DEVICES_PAGE = 500;

/** Followed by a character's avatar: the greeting a tab's character info shows for it, `{ id, order }`. */
export const SHOWN_GREETING = 'view/greeting/';

const WORLD_INFO = 'world_info';
const GROUP_PLACE = 'group:';
const LINK = '\u0001';

/**
 * Where a request reads its settings: its tab, its device, its tab's line (the tree and the message it is at), the
 * speaking character and, in a group, the group of the chat.
 * @typedef {object} PlaceContext
 * @property {string | null} [session]
 * @property {string | null} [device]
 * @property {{ tree: bigint, at: bigint | null } | null} [line]
 * @property {string | null} [avatar]
 * @property {string | null} [groupId]
 * @property {bigint | null} [world] the world the settings' subject belongs to (an entry's or a world's), when it is
 *   not the chat's or the character's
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
 * A chat's statements as its state at a message holds them: each one of a setting's value alone at its own key, those
 * first, then the others, in their order, at `CHAT_STATEMENTS`.
 * @param {{ field: string, json: string }[]} state
 * @returns {{ statements: Statement[] }}
 */
function chatStatements(state) {
    /** @type {Record<string, unknown>} */
    const values = {};
    /** @type {Statement[]} */
    let others = [];
    for (const e of state) {
        if (e.field === CHAT_STATEMENTS) {
            const parsed = JSON.parse(e.json);
            others = Array.isArray(parsed) ? parsed : [];
        } else if (e.field.startsWith(CHAT_SETTING)) values[e.field.slice(CHAT_SETTING.length)] = JSON.parse(e.json);
    }
    return { statements: [...singles(values), ...others] };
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
 * Every place but the user's, closest first within each level. A constant number of store reads: the tab's view, the
 * device, the line's chat state, the pinned bookmarks on the line's path and their statements, the character's card,
 * the groups that state settings, and the world's book.
 * @param {Stores} stores
 * @param {{ statements: Record<string, any> }} model the user's settings model, holding the characters' and groups' statements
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
    if (line) places.push({ level: 'chat', id: String(line.tree), ...chatStatements(state) });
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
 * In a group, the groups after the speaker on the character level, of those that state settings: the chat's group,
 * then every other group the speaker is a member of (by avatar, or by the exact name upstream's older groups stored),
 * in key order. One read of the stating groups' member lists.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {Record<string, any>} levels
 * @param {string} groupId the chat's group
 * @param {string | null} avatar the speaker
 * @param {import('./entity-values.js').StoredEntity | null} card the speaker's card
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
 * Every place but the user's for a tab, device, chat position and subject: the line is the tree and message given,
 * else the tab's own.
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
 * A place a tab states settings at. `level` names it as the settings levels do, a group's place being at `group`;
 * `name`: a device's, when it has a record.
 * @typedef {{ level: string, id: string, name?: string }} StatingPlace
 */

/**
 * The places a tab's statements are made at besides the user's, closest first: its tab; its line's chat and the
 * nearest pinned bookmark at or above the line's message; its chat owner's (a character's or a group's); the world of
 * `places`; its device, unless deleted. `line`: the tree and the message (its key) a chat statement is made at.
 * Reads the tab's pointer, the pinned bookmarks on the line's path, and the device.
 * @param {Stores} stores
 * @param {{ session?: string | null, device?: string | null, avatar?: string | null, groupId?: string | null, places: Place[] }} context
 *   `places`: those read for the tab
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
 * The pinned bookmarks on the line's path (its message included) and at its tree's root, nearest first.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ tree: bigint, at: bigint | null }} line
 * @returns {Promise<bigint[]>}
 */
function pinnedAbove(chats, line) {
    return chats.store.chatQuery('pinnedAbove', { tree: line.tree, ...(line.at === null ? {} : { at: line.at }) });
}

/**
 * The pinned bookmarks above the line that state settings, nearest first: of the tree's bookmark settings, only those
 * of the bookmarks above are read.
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
 * A change to a place's statements (`changed` in the cascade). `unless`: the change isn't made when this holds of
 * the place's statements as they are when it would be.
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
 * @param {(records: object[], id: bigint) => void} [options.created] adds what a new entity holds besides the statements
 * @param {(entity: import('./entity-values.js').StoredEntity | null) => { statements?: Statement[] }} [options.read]
 *   the place's statements as its level reads them, for `change.unless`; throws when the place takes no statements
 * @returns {Promise<boolean>} whether the change was made (false when `change.unless` held)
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
 * Writes a statement change at a place other than the user's, a character's or a group's; `change.unless` is honoured
 * at a tab, a device, a world and a bookmark.
 * @param {Stores} stores
 * @param {{ level: string, id?: string }} place
 * @param {PlaceChange} change
 * @param {{ actor: import('./world-info-engine.js').Actor | null, line?: { tree: bigint, at: string | null } | null, userAgent?: string }} options
 *   line: the tree and the message (its key) a chat statement is made at
 */
export async function writePlace({ lib, chats }, place, change, { actor, line = null, userAgent = '' }) {
    const id = place.id ?? '';
    if (place.level === 'tab') return writeEntityPlace(lib, TYPE.tabView, id, PLACE_FIELD, change, actor);
    if (place.level === 'device') {
        const record = deviceRecordOf(userAgent);
        return writeEntityPlace(lib, TYPE.device, id, PLACE_FIELD, change, actor, {
            read: (entity) => {
                if (jsonOf(entity, DEVICE_FIELDS.deleted) !== undefined) throw new Error(`the device ${id} is deleted`);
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
        if (!line) throw new Error('a bookmark statement needs the tree it is in');
        return writeEntityPlace(lib, TYPE.bookmarkSettings, String(line.tree), `${BOOKMARK_FIELD}${id.slice('bookmark:'.length)}`, change, actor);
    }
    if (place.level === 'chat') {
        if (!line) throw new Error('a chat statement needs the message it is made at');
        if (change.unless) throw new Error('a chat statement is made unconditionally');
        /** @type {Record<string, unknown>} */
        const set = {};
        /** @type {string[]} */
        const taken = [];
        for (const [field, value] of Object.entries(change.set ?? {})) set[`${CHAT_SETTING}${field}`] = value;
        for (const field of change.delete ?? []) taken.push(`${CHAT_SETTING}${field}`);
        if (change.put?.length || change.remove?.length) {
            // A statement of one setting's value alone is at its own key, as `set` and `delete` have it.
            for (const statement of change.put ?? []) {
                const field = singleOf(statement);
                if (field !== undefined) set[`${CHAT_SETTING}${field}`] = statement.value;
            }
            for (const subject of change.remove ?? []) {
                const field = singleOf({ ...subject, value: undefined });
                if (field !== undefined) taken.push(`${CHAT_SETTING}${field}`);
            }
            const [at] = line.at ? await chats.messageIds([line.at]) : [null];
            const state = await chats.store.chatQuery('state', { tree: line.tree, ...(at === null || at === undefined ? {} : { at }) });
            const was = /** @type {{ field: string, json: string }[]} */ (state).find(e => e.field === CHAT_STATEMENTS)?.json;
            const parsed = was === undefined ? [] : JSON.parse(was);
            const others = changed(Array.isArray(parsed) ? parsed : [], { put: (change.put ?? []).filter(statement => singleOf(statement) === undefined), remove: change.remove });
            if (JSON.stringify(others) !== JSON.stringify(parsed)) set[CHAT_STATEMENTS] = others;
        }
        const by = actor ?? { user: '', session: null };
        const done = await chats.mergeMetadata({ tree: line.tree, at: line.at, set, unset: line.at === null ? taken : [], actor: by });
        if (!done.ok) throw new Error(`the chat statement wasn't made: ${done.reason}`);
        if (line.at === null || taken.length === 0) return;
        const reverted = await chats.revertStatements({ tree: line.tree, at: line.at, keys: taken, actor: by });
        if (!reverted.ok) throw new Error(`the chat statement wasn't taken back: ${reverted.reason}`);
        return;
    }
    throw new Error(`no place ${place.level} written here`);
}

/**
 * Gives a tab that states nothing the statements another tab makes, as one change by the tab given.
 * @param {Stores} stores
 * @param {string} from the tab (session) whose statements are copied
 * @param {string} to the tab that takes them
 * @param {import('./world-info-engine.js').Actor | null} actor
 * @returns {Promise<boolean>} whether `to` took them: false when it states something already, or `from` states nothing
 */
export async function copyTabStatements(stores, from, to, actor) {
    const { statements = [] } = statementsOf(jsonOf(await stores.lib.entity(TYPE.tabView, from), PLACE_FIELD));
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
 * Marks a device seen now, when it has a record.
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
 * Every device the user has a record of, deleted ones too.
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
 * Makes a device's record, when it has none, as its first statement would.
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
 * Renames, deletes or restores a device's record.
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
