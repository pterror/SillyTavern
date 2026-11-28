import { CHAT_BUNDLE, CHAT_SETTING, FIELD, STATEMENT_PREFIX, TYPE } from './library-codes.js';
import { historyWrites } from './entity-values.js';
import { MODE } from './chat-engine.js';
import { GROUP_LIST, groupObject } from './library-engine.js';

/** On a tab's view, a device and a world's book: the statements made there, `{ bundles?, overrides? }`. */
export const PLACE_FIELD = `${STATEMENT_PREFIX}settings`;

/** On a tree's bookmark settings (keyed by the tree's id), followed by a bookmark's id: the bookmark's statements. */
export const BOOKMARK_FIELD = `${STATEMENT_PREFIX}settings:`;

export const DEVICE_FIELDS = Object.freeze({ name: 'device:name', mobile: 'device:mobile', seen: 'device:seen' });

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
 * @typedef {{ lib: import('./library-engine.js').LibraryEngine, chats: import('./chat-engine.js').ChatEngine }} Stores
 */

/**
 * @param {string | undefined} json
 * @returns {{ bundles?: Record<string, string>, overrides?: Record<string, unknown> }}
 */
function statementsOf(json) {
    const parsed = json === undefined ? null : JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return {};
    return {
        ...(parsed.bundles && typeof parsed.bundles === 'object' ? { bundles: parsed.bundles } : {}),
        ...(parsed.overrides && typeof parsed.overrides === 'object' ? { overrides: parsed.overrides } : {}),
    };
}

/**
 * @param {import('./entity-values.js').StoredEntity | null} entity
 * @param {string} field
 */
function jsonOf(entity, field) {
    return entity?.values.find(v => v.field === field)?.json;
}

/**
 * @param {{ variable: boolean, field: string, json: string }[]} state
 */
function chatStatements(state) {
    /** @type {Record<string, unknown>} */
    const overrides = {};
    /** @type {Record<string, string>} */
    const bundles = {};
    for (const e of state) {
        if (e.variable) continue;
        if (e.field.startsWith(CHAT_SETTING)) overrides[e.field.slice(CHAT_SETTING.length)] = JSON.parse(e.json);
        else if (e.field.startsWith(CHAT_BUNDLE)) bundles[e.field.slice(CHAT_BUNDLE.length)] = JSON.parse(e.json);
    }
    return { overrides, bundles };
}

/**
 * @param {{ variable: boolean, field: string, json: string }[]} state
 * @returns {bigint | null}
 */
function chatWorld(state) {
    const link = state.find(e => !e.variable && e.field === WORLD_INFO)?.json;
    if (!link?.startsWith(LINK)) return null;
    return BigInt(link.slice(1).split(' ')[0]);
}

/**
 * Every place but the user's, closest first within each level. A constant number of store reads: the tab's view, the
 * device, the line's chat state, its tree's bookmark settings and the bookmarks they name with the line's path, the
 * character's card, the groups that state settings, and the world's book.
 * @param {Stores} stores
 * @param {{ statements: Record<string, any> }} model the user's settings model, holding the characters' and groups' statements
 * @param {PlaceContext} context
 * @returns {Promise<Place[]>}
 */
export async function readPlaces({ lib, chats }, model, context) {
    const { session = null, device = null, line = null, avatar = null, groupId = null, world: subjectWorld = null } = context;
    const [tab, deviceEntity, state, marks] = await Promise.all([
        session && session !== 'none' ? lib.entity(TYPE.tabView, session) : null,
        device ? lib.entity(TYPE.device, device) : null,
        line ? chats.store.chatQuery('state', { tree: line.tree, ...(line.at === null ? {} : { at: line.at }) }) : [],
        line ? lib.entity(TYPE.bookmarkSettings, String(line.tree)) : null,
    ]);
    /** @type {Place[]} */
    const places = [];
    if (tab) places.push({ level: 'tab', id: session ?? undefined, ...statementsOf(jsonOf(tab, PLACE_FIELD)) });
    if (line) places.push({ level: 'chat', id: String(line.tree), ...chatStatements(state) });
    if (line && marks) places.push(...await pinnedAbove(chats, line, marks));
    const levels = model.statements.levels ?? {};
    const card = avatar ? await lib.entity(TYPE.character, avatar) : null;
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
    if (deviceEntity) places.push({ level: 'device', id: device ?? undefined, ...statementsOf(jsonOf(deviceEntity, PLACE_FIELD)) });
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
 * The pinned bookmarks on the line's path that state settings, nearest first: the tree's bookmark settings list the
 * bookmarks that state any, and the bookmarks' own records say where each is now and whether it is pinned.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ tree: bigint, at: bigint | null }} line
 * @param {import('./entity-values.js').StoredEntity} marks
 * @returns {Promise<Place[]>}
 */
async function pinnedAbove(chats, line, marks) {
    const stated = marks.values.filter(v => typeof v.field === 'string' && v.field.startsWith(BOOKMARK_FIELD) && v.json !== undefined);
    if (stated.length === 0) return [];
    const ids = stated.map(v => BigInt(/** @type {string} */ (v.field).slice(BOOKMARK_FIELD.length)));
    const [bookmarks, path] = await Promise.all([
        chats.store.chatQuery('bookmarks', { ids }),
        line.at === null ? [] : chats.store.chatQuery('path', { tree: line.tree, at: line.at }),
    ]);
    /** @type {Map<bigint, number>} */
    const depth = new Map(path.map((/** @type {bigint} */ m, /** @type {number} */ i) => [m, i]));
    const depthOf = (/** @type {{ at: bigint | null }} */ bookmark) => (bookmark.at === null ? -1 : depth.get(bookmark.at));
    return stated
        .map((v, i) => ({ statements: statementsOf(v.json), bookmark: bookmarks[i] }))
        .filter(({ bookmark }) => bookmark && bookmark.mode === MODE.pinned && depthOf(bookmark) !== undefined)
        .sort((a, b) => /** @type {number} */ (depthOf(b.bookmark)) - /** @type {number} */ (depthOf(a.bookmark)))
        .map(({ statements, bookmark }) => ({ level: 'bookmarks', id: `bookmark:${bookmark.id}`, ...statements }));
}

/**
 * @typedef {object} PlaceChange
 * @property {Record<string, unknown>} [set]
 * @property {string[]} [delete]
 * @property {Record<string, string | null>} [bundles] a group's bundle, or null to state none
 */

/**
 * @param {{ bundles?: Record<string, string>, overrides?: Record<string, unknown> }} was
 * @param {PlaceChange} change
 */
function changed(was, change) {
    const bundles = { ...was.bundles };
    const overrides = { ...was.overrides };
    for (const [group, ref] of Object.entries(change.bundles ?? {})) {
        if (ref === null) delete bundles[group];
        else bundles[group] = ref;
    }
    for (const [field, value] of Object.entries(change.set ?? {})) overrides[field] = value;
    for (const field of change.delete ?? []) delete overrides[field];
    return {
        ...(Object.keys(bundles).length ? { bundles } : {}),
        ...(Object.keys(overrides).length ? { overrides } : {}),
    };
}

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
 * @param {(records: object[], id: bigint) => void} [created] adds what a new entity holds besides the statements
 */
async function writeEntityPlace(lib, type, key, field, change, actor, created) {
    return lib.serialized(type, key, async () => {
        const entity = await lib.entity(type, key);
        const was = jsonOf(entity, field);
        const next = changed(statementsOf(was), change);
        const json = Object.keys(next).length ? JSON.stringify(next) : undefined;
        if (json === was) return;
        /** @type {object[]} */
        const records = [];
        const stamp = await lib.stamper(actor, records);
        const writes = historyWrites(stamp);
        const id = entity ? entity.id : lib.nextId++;
        if (!entity) {
            records.push({ kind: 'entityCreate', entity: id, type, key, added: Date.now() });
            created?.(records, id);
        }
        if (json === undefined) records.push(...writes.delete(id, field));
        else records.push(...writes.json(id, field, json, was));
        await lib.store.commit(records);
    });
}

/**
 * Writes a statement change at a place other than the user's, a character's or a group's.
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
        return writeEntityPlace(lib, TYPE.device, id, PLACE_FIELD, change, actor, (records, entity) => {
            records.push(
                { kind: 'jsonValue', entity, field: DEVICE_FIELDS.name, json: JSON.stringify(record.name) },
                { kind: 'jsonValue', entity, field: DEVICE_FIELDS.mobile, json: JSON.stringify(record.mobile) },
                { kind: 'jsonValue', entity, field: DEVICE_FIELDS.seen, json: JSON.stringify(Date.now()) },
            );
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
        /** @type {Record<string, unknown>} */
        const set = {};
        /** @type {string[]} */
        const taken = [];
        for (const [field, value] of Object.entries(change.set ?? {})) set[`${CHAT_SETTING}${field}`] = value;
        for (const field of change.delete ?? []) taken.push(`${CHAT_SETTING}${field}`);
        for (const [group, ref] of Object.entries(change.bundles ?? {})) {
            if (ref === null) taken.push(`${CHAT_BUNDLE}${group}`);
            else set[`${CHAT_BUNDLE}${group}`] = ref;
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
        await lib.store.commit(records);
    });
}

/**
 * @param {import('./entity-values.js').StoredEntity} entity
 * @returns {{ id: string, name: string, mobile: boolean, seen: number | null }}
 */
export function deviceRecord(entity) {
    const read = (/** @type {string} */ field) => {
        const json = jsonOf(entity, field);
        return json === undefined ? undefined : JSON.parse(json);
    };
    return { id: entity.key, name: String(read(DEVICE_FIELDS.name) ?? ''), mobile: read(DEVICE_FIELDS.mobile) === true, seen: typeof read(DEVICE_FIELDS.seen) === 'number' ? read(DEVICE_FIELDS.seen) : null };
}
