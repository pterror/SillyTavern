import { STATEMENT_PREFIX, TYPE } from './library-codes.js';
import { AUTHOR } from './chat-engine.js';
import { basedOn, historyWrites } from './entity-values.js';
import { LOREBOOK, heldUnder, linkedLorebook, statementKey, statementsHeld } from './held.js';
import { changed } from './settings-cascade.js';

/** `Statement[]` field on a tab view, device, character, or world book. */
export const PLACE_FIELD = `${STATEMENT_PREFIX}settings`;

/** Prefix of per-bookmark `Statement[]` fields (`${BOOKMARK_FIELD}<bookmark id>`) on the tree's bookmark settings. */
export const BOOKMARK_FIELD = `${STATEMENT_PREFIX}settings:`;

/** Device record fields. `deleted`: deletion time; a deleted device's statements are ignored until restored. */
export const DEVICE_FIELDS = Object.freeze({ name: 'device:name', mobile: 'device:mobile', seen: 'device:seen', deleted: 'device:deleted' });

const DEVICES_PAGE = 500;

/**
 * @typedef {object} PlaceContext
 * @property {string | null} [session]
 * @property {string | null} [device]
 * @property {import('./held.js').Point | null} [point]
 * @property {bigint | null} [character] the one who speaks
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
 * What a character states.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint} character
 * @returns {Promise<{ place: Place, book: bigint | null } | null>} `book`: its main lorebook; null if the character is gone
 */
export async function characterPlace(lib, character) {
    const card = await lib.character(character, { fields: [PLACE_FIELD], lists: [] });
    return card && { place: { level: 'character', id: `character:${character}`, ...statementsOf(jsonOf(card, PLACE_FIELD)) }, book: card.link?.book ?? null };
}

/**
 * All non-user places, closest first within each level.
 * @param {Stores} stores
 * @param {PlaceContext} context
 * @returns {Promise<Place[]>}
 */
export async function readPlaces({ lib, chats }, { session = null, device = null, point = null, character = null, world: subjectWorld = null }) {
    const [tab, deviceEntity, chat, lorebooks, bookmarks, spoken] = await Promise.all([
        session && session !== 'none' ? lib.entity(TYPE.tabView, session) : null,
        device ? lib.entity(TYPE.device, device) : null,
        point ? statementsHeld(chats.store, point) : [],
        point && subjectWorld === null ? heldUnder(chats.store, point, LOREBOOK) : [],
        point ? bookmarkPlaces({ lib, chats }, point) : [],
        character === null ? null : characterPlace(lib, character),
    ]);
    /** @type {Place[]} */
    const places = [];
    if (tab) places.push({ level: 'tab', id: session ?? undefined, ...statementsOf(jsonOf(tab, PLACE_FIELD)) });
    if (point) places.push({ level: 'chat', id: String(point.tree), ...(chat.length ? { statements: chat } : {}) });
    places.push(...bookmarks);
    if (spoken) places.push(spoken.place);
    let worlds = subjectWorld === null ? lorebooks.map(e => linkedLorebook(e.json)).filter(id => id !== null) : [subjectWorld];
    if (worlds.length === 0 && spoken?.book) worlds = [spoken.book];
    for (const book of worlds.length ? await lib.entities([...new Set(worlds)], { fields: [PLACE_FIELD], lists: [] }) : []) {
        if (book && !book.binned) places.push({ level: 'world', id: `book:${book.id}`, ...statementsOf(jsonOf(book, PLACE_FIELD)) });
    }
    if (deviceEntity && jsonOf(deviceEntity, DEVICE_FIELDS.deleted) === undefined) places.push({ level: 'device', id: device ?? undefined, ...statementsOf(jsonOf(deviceEntity, PLACE_FIELD)) });
    return places;
}

/**
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {string | null | undefined} session
 * @returns {Promise<import('./held.js').Point | null>} where the session is
 */
export async function pointOfSession(chats, session) {
    const pointer = session && session !== 'none' ? await chats.pointer(session) : null;
    if (!pointer) return null;
    const [at] = pointer.at ? await chats.messageIds([pointer.at]) : [null];
    return { tree: pointer.tree, at: at ?? null };
}

/**
 * `readPlaces` with the session's own point where none is given.
 * @param {Stores} stores
 * @param {PlaceContext} context
 * @returns {Promise<Place[]>}
 */
export async function placesFor(stores, context) {
    return readPlaces(stores, { ...context, point: context.point ?? await pointOfSession(stores.chats, context.session) });
}

/**
 * Write target place. `name`: device record name.
 * @typedef {{ level: string, id: string, name?: string }} StatingPlace
 */

/**
 * Non-user write targets, closest first: tab; the point and the nearest pinned bookmark at or above it; character; the
 * world in `places`; device unless deleted.
 * @param {Stores} stores
 * @param {{ session?: string | null, device?: string | null, character?: bigint | null, point?: import('./held.js').Point | null, places: Place[] }} context
 *   `point`: default the session's; `places`: as read for the tab
 * @returns {Promise<{ places: StatingPlace[], point: import('./held.js').Point | null }>}
 */
export async function statingPlaces({ lib, chats }, { session = null, device = null, character = null, point = null, places }) {
    const tab = session && session !== 'none' ? session : null;
    const [where, deviceEntity] = await Promise.all([
        point ?? pointOfSession(chats, tab),
        device ? lib.entity(TYPE.device, device) : null,
    ]);
    /** @type {StatingPlace[]} */
    const stating = [];
    if (tab) stating.push({ level: 'tab', id: tab });
    if (where) {
        stating.push({ level: 'chat', id: String(where.tree) });
        const [bookmark] = await pinnedAbove(chats, where);
        if (bookmark !== undefined) stating.push({ level: 'bookmarks', id: `bookmark:${bookmark}` });
    }
    if (character !== null) stating.push({ level: 'character', id: `character:${character}` });
    const world = places.find(place => place.level === 'world');
    if (world?.id) stating.push({ level: 'world', id: world.id });
    if (device && jsonOf(deviceEntity, DEVICE_FIELDS.deleted) === undefined) {
        stating.push({ level: 'device', id: device, ...(deviceEntity ? { name: deviceRecord(deviceEntity).name } : {}) });
    }
    return { places: stating, point: where };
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
async function writeEntityPlace(lib, type, key, field, change, actor, { created, read } = {}) {
    return lib.serialized(type, key, async () => commitEntityPlace(lib, await lib.entity(type, key), { type, key }, field, change, actor, { created, read }));
}

/**
 * `writeEntityPlace` inside the entity's lane.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./entity-values.js').StoredEntity | null} entity
 * @param {{ type: number, key: string }} made what it is created as when null
 * @param {string} field
 * @param {PlaceChange} change
 * @param {import('./world-info-engine.js').Actor | null} actor
 * @param {{ created?: (records: object[], id: bigint) => void, read?: (entity: import('./entity-values.js').StoredEntity | null) => { statements?: Statement[] } }} [options]
 */
async function commitEntityPlace(lib, entity, { type, key }, field, change, actor, { created, read = e => statementsOf(jsonOf(e, field)) } = {}) {
    const { statements = [] } = read(entity);
    if (change.unless?.(statements)) return false;
    const was = jsonOf(entity, field);
    const next = changed(statementsOf(was).statements, change);
    const json = next.length ? JSON.stringify(next) : undefined;
    if (json === was) return true;
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper(actor, records));
    const id = entity ? entity.id : lib.nextId++;
    if (!entity) {
        records.push({ kind: 'entityCreate', entity: id, type, key, added: Date.now() });
        created?.(records, id);
    }
    records.push(...basedOn(entity, json === undefined ? writes.delete(id, field) : writes.json(id, field, json, was)));
    await lib.store.commit(records);
    return true;
}

/**
 * Writes to any place except user.
 * @param {Stores} stores
 * @param {{ level: string, id?: string }} place
 * @param {PlaceChange} change
 * @param {{ actor: import('./world-info-engine.js').Actor | null, point?: import('./held.js').Point | null, userAgent?: string }} options
 *   `point`: for chat and bookmark statements
 */
export async function writePlace(stores, place, change, { actor, point = null, userAgent = '' }) {
    const { lib } = stores;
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
    if (place.level === 'character') {
        const character = BigInt(id.slice('character:'.length));
        return lib.inLane(character, async () => {
            const entity = await lib.character(character, { fields: [PLACE_FIELD], lists: [] });
            if (!entity) throw new Error(`no character ${character}`);
            return commitEntityPlace(lib, entity, { type: TYPE.character, key: entity.key }, PLACE_FIELD, change, actor);
        });
    }
    if (place.level === 'world') {
        const [book] = await lib.entities([BigInt(id.slice('book:'.length))]);
        if (!book) throw new Error(`no world ${id}`);
        return writeEntityPlace(lib, TYPE.book, book.key, PLACE_FIELD, change, actor);
    }
    if (place.level === 'bookmarks') {
        if (!point) throw new Error('bookmark statement requires a point');
        return writeEntityPlace(lib, TYPE.bookmarkSettings, String(point.tree), `${BOOKMARK_FIELD}${id.slice('bookmark:'.length)}`, change, actor);
    }
    if (place.level === 'chat') {
        if (!point) throw new Error('chat statement requires a point');
        return writePoint(stores, point, change, actor);
    }
    throw new Error(`writePlace: unsupported level ${place.level}`);
}

/**
 * The statements a chat-level `writePlace` at `point` edits, nearest first, one a key.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {import('./held.js').Point} point
 * @returns {Promise<Statement[]>}
 */
export async function chatListAt(chats, point) {
    /** @type {Map<string, Statement>} */
    const byKey = new Map();
    for (const statement of await statementsHeld(chats.store, point)) {
        const key = statementKey(statement);
        if (!byKey.has(key)) byKey.set(key, statement);
    }
    return [...byKey.values()];
}

/**
 * What turns the statements held at a point into `next`. The latest change is the nearest, so what `next` puts before
 * statements that stay is stated again, last to first.
 * @param {Statement[]} held nearest first, one a key
 * @param {Statement[]} next
 * @returns {{ key: string, value?: string }[]} in the order to write; without `value` the key is unset
 */
export function heldChanges(held, next) {
    const text = (/** @type {Statement} */ s) => JSON.stringify(s);
    const kept = new Set(next.map(statementKey));
    const left = held.filter(s => kept.has(statementKey(s)));
    let stays = 0;
    while (stays < next.length) {
        const again = new Set(next.slice(0, next.length - stays - 1).map(statementKey));
        const rest = left.filter(s => !again.has(statementKey(s)));
        const tail = next.slice(next.length - stays - 1);
        if (rest.length !== tail.length || rest.some((s, i) => text(s) !== text(tail[i]))) break;
        stays++;
    }
    return [
        ...held.map(statementKey).filter(key => !kept.has(key)).map(key => ({ key })),
        ...next.slice(0, next.length - stays).reverse().map(s => ({ key: statementKey(s), value: text(s) })),
    ];
}

/**
 * @param {Stores} stores
 * @param {import('./held.js').Point} point
 * @param {PlaceChange} change
 * @param {import('./world-info-engine.js').Actor | null} actor
 * @returns {Promise<boolean>} false when `change.unless` held
 */
function writePoint({ chats }, point, change, actor) {
    return chats.serialized(point.tree, async () => {
        const held = await chatListAt(chats, point);
        if (change.unless?.(held)) return false;
        const changes = heldChanges(held, changed(held, change));
        if (changes.length === 0) return true;
        /** @type {object[]} */
        const records = [];
        const { user, session } = await chats.actorIds(actor ?? { user: '', session: null }, records);
        const where = point.at === null ? { tree: point.tree } : { message: point.at };
        const time = chats.now();
        for (const { key, value } of changes) {
            records.push({
                kind: 'stateChange', id: chats.next.change++, ...where, time, author: AUTHOR.user, key, user,
                ...(session === null ? {} : { session }), ...(value === undefined ? {} : { value }),
            });
        }
        await chats.store.commit(records);
        return true;
    });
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
