import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { FONT_BYTES_AT_MOST, IMAGE_BYTES_AT_MOST } from '@st/name-styles/protocol';
import { isEmptyNameStyle, storedImageUrl, storedNameStyle } from '@st/name-styles/name-style';
import { FIELD, NAME_STYLE_FIELD, TYPE } from './library-codes.js';
import { thumbnailsOf } from './thumbnail-urls.js';
import { basedOn, historyWrites } from './entity-values.js';
import { BOOKMARK_NAME_STYLE } from './bookmark-name-styles.js';
import { FONT_FIELD, SHARED_NAME_STYLE_FIELD, WORLD_PICTURE_FIELD } from './world-info-engine.js';

export const FONTS_DIRECTORY = 'fonts';
export const STORED_IMAGES_DIRECTORY = 'stored-images';
export const USER_NAME_STYLES = 'user';
export const THEME_FIELD = 'theme';
export const MARK_FIELD = 'mark';
export const USER_SHARED_FIELD = 'shared:';
const BOOKMARK_THING = 'bookmark-';

const KINDS = new Map([[TYPE.place, 'entry'], [TYPE.book, 'world'], [TYPE.character, 'character'], [TYPE.persona, 'persona'], [TYPE.tag, 'tag'], [TYPE.group, 'group']]);
const TYPES_WITH_HISTORY = new Set([TYPE.entry, TYPE.persona]);

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {import('./entity-values.js').StoredEntity} StoredEntity
 * @typedef {import('@st/name-styles/server').Ports} Ports
 * @typedef {import('@st/name-styles/server').Who} Who
 * @typedef {import('@st/name-styles/protocol').SharedNameStyleRef} SharedNameStyleRef
 */

/**
 * @param {StoredEntity | null | undefined} entity
 * @param {string | number} field
 * @returns {unknown}
 */
function jsonOf(entity, field) {
    const v = entity?.values.find(x => x.field === field);
    if (!v) return undefined;
    return v.json !== undefined ? JSON.parse(v.json) : v.text;
}

/**
 * @param {Buffer} bytes
 * @returns {'woff2' | 'woff' | 'ttf' | 'otf' | null}
 */
export function fontFormatOf(bytes) {
    const head = bytes.subarray(0, 4).toString('latin1');
    if (head === 'wOF2') return 'woff2';
    if (head === 'wOFF') return 'woff';
    if (head === 'OTTO') return 'otf';
    if (head === '\x00\x01\x00\x00' || head === 'true') return 'ttf';
    return null;
}

/**
 * @param {Buffer} bytes
 * @returns {'png' | 'jpg' | 'webp' | 'gif' | null}
 */
export function imageFormatOf(bytes) {
    if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
    if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
    if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'gif';
    return null;
}

/**
 * @param {string} root user data directory
 */
export const fontsDirectory = root => path.join(root, FONTS_DIRECTORY);

/**
 * @param {string} root user data directory
 */
export const storedImagesDirectory = root => path.join(root, STORED_IMAGES_DIRECTORY);

/**
 * @param {string} root
 * @param {Buffer} bytes
 * @returns {Promise<string | null>} font id, or null if `bytes` isn't a font
 */
export function putFont(root, bytes) {
    const format = fontFormatOf(bytes);
    return format === null ? Promise.resolve(null) : putByHash(fontsDirectory(root), bytes, format);
}

/**
 * Content-addressed: the id is the bytes' hash, so an id never refers to different bytes.
 * @param {string} dir
 * @param {Buffer} bytes
 * @param {string} format
 * @returns {Promise<string>} id
 */
async function putByHash(dir, bytes, format) {
    const id = `${crypto.createHash('sha256').update(bytes).digest('hex')}.${format}`;
    const file = path.join(dir, id);
    if (fs.existsSync(file)) return id;
    await fs.promises.mkdir(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.promises.writeFile(tmp, bytes);
    await fs.promises.rename(tmp, file);
    return id;
}

/**
 * Stores an uploaded image content-addressed in the user's image store.
 * @param {string} root user data directory
 * @param {import('@st/server-ui').Upload} file
 * @returns {Promise<{ id: string } | { rejected: string }>}
 */
export async function storeImage(root, file) {
    if (file.size > IMAGE_BYTES_AT_MOST) return { rejected: `Images can be at most ${IMAGE_BYTES_AT_MOST / 1024 / 1024} MB.` };
    const bytes = await fs.promises.readFile(file.path);
    const format = imageFormatOf(bytes);
    if (format === null) return { rejected: 'Not an image. Use PNG, JPEG, WebP or GIF.' };
    return { id: await putByHash(storedImagesDirectory(root), bytes, format) };
}

/**
 * @param {StoredEntity | null} book
 * @returns {{ id: string, name: string }[]}
 */
export function fontsOfBook(book) {
    return (book?.values ?? []).flatMap(v => (typeof v.field === 'string' && v.field.startsWith(FONT_FIELD) && v.text !== undefined
        ? [{ id: v.field.slice(FONT_FIELD.length), name: v.text }]
        : []));
}

/**
 * @param {LibraryEngine} lib
 * @param {string} root
 * @param {bigint} book
 * @returns {Promise<{ id: string, name: string, data: string }[]>}
 */
export async function worldFontsForFile(lib, root, book) {
    const [entity] = await lib.entities([book]);
    const out = [];
    for (const font of fontsOfBook(entity)) {
        const bytes = await fs.promises.readFile(path.join(fontsDirectory(root), font.id)).catch(() => null);
        if (bytes) out.push({ ...font, data: bytes.toString('base64') });
    }
    return out;
}

/**
 * Stores each valid font; entries that aren't fonts are skipped.
 * @param {string} root
 * @param {unknown} fonts
 * @returns {Promise<{ id: string, name: string }[]>}
 */
export async function putFontsOfFile(root, fonts) {
    if (!Array.isArray(fonts)) return [];
    const out = [];
    for (const font of fonts) {
        if (typeof font?.data !== 'string' || typeof font?.name !== 'string') continue;
        const bytes = Buffer.from(font.data, 'base64');
        if (bytes.length > FONT_BYTES_AT_MOST) continue;
        const id = await putFont(root, bytes);
        if (id !== null) out.push({ id, name: font.name.slice(0, 100) });
    }
    return out;
}

/**
 * @param {bigint} book
 * @param {{ id: string, name: string }[]} fonts
 */
export const fontRecords = (book, fonts) => fonts.map(f => ({ kind: 'textValue', entity: book, field: FONT_FIELD + f.id, text: f.name }));

/**
 * @param {LibraryEngine} lib
 * @param {string} key
 * @param {(string | number)[]} [fields]
 */
async function nameStyleEntity(lib, key, fields) {
    const [id] = await lib.ids(TYPE.nameStyle, [key]);
    if (id === null) return { id: null, entity: null };
    const [entity] = await lib.entities([id], fields ? { fields, lists: [] } : undefined);
    return { id, entity };
}

/**
 * @param {LibraryEngine} lib
 * @param {bigint | null} id
 * @param {string} key
 * @param {object[]} records
 */
function created(lib, id, key, records) {
    if (id !== null) return id;
    const made = lib.nextId++;
    records.push({ kind: 'entityCreate', entity: made, type: TYPE.nameStyle, key, added: Date.now() });
    return made;
}

/**
 * @param {bigint} entity
 * @param {string | number} field
 * @param {unknown} before
 * @param {unknown} value undefined deletes the field
 * @param {ReturnType<typeof historyWrites> | null} writes
 */
function fieldRecords(entity, field, before, value, writes) {
    const was = before === undefined ? undefined : JSON.stringify(before);
    const json = value === undefined ? undefined : JSON.stringify(value);
    if (was === json) return [];
    if (json === undefined) return writes ? writes.delete(entity, field) : [{ kind: 'valueDelete', entity, field }];
    return writes ? writes.json(entity, field, json, was) : [{ kind: 'jsonValue', entity, field, json }];
}

/**
 * @param {{ libOf: (user: import('@st/server-ui').User) => Promise<LibraryEngine> }} wiring
 * @returns {Ports}
 */
export function nameStylesPorts({ libOf }) {
    const actorOf = (/** @type {Who} */ who) => ({ user: who.user.handle, session: who.session });
    const sharedField = (/** @type {string | null} */ world, /** @type {string} */ id) => (world === null ? USER_SHARED_FIELD + id : SHARED_NAME_STYLE_FIELD + id);

    /**
     * @template T
     * @param {LibraryEngine} lib
     * @param {string | null} world
     * @param {(owner: bigint | null, records: object[], commit: (records: object[]) => Promise<unknown>) => Promise<T>} write
     * @returns {Promise<T | 'missing'>}
     */
    const withOwner = (lib, world, write) => (world === null
        ? lib.serialized(TYPE.nameStyle, USER_NAME_STYLES, async () => {
            const records = [];
            const { id } = await nameStyleEntity(lib, USER_NAME_STYLES, []);
            return write(id, records, written => lib.store.commit(written));
        })
        : lib.books.inWorld(BigInt(world), () => write(BigInt(world), [], records => lib.store.commit(records))));

    /**
     * @param {LibraryEngine} lib
     * @param {string | null} world
     * @param {string[]} ids
     */
    const sharedIn = async (lib, world, ids) => {
        const fields = ids.map(id => sharedField(world, id));
        if (world === null) {
            const { entity } = await nameStyleEntity(lib, USER_NAME_STYLES, fields);
            return fields.map(f => jsonOf(entity, f));
        }
        const [book] = await lib.entities([BigInt(world)], { fields, lists: [] });
        return fields.map(f => (book?.type === TYPE.book ? jsonOf(book, f) : undefined));
    };

    /**
     * Edits a field of the user's own name style; an empty value clears it.
     * @param {LibraryEngine} lib
     * @param {string} field
     * @param {(current: unknown) => object | { rejected: string }} edit
     * @returns {Promise<import('@st/name-styles/server').NameStyleWriteStatus>}
     */
    const editUserField = (lib, field, edit) => lib.serialized(TYPE.nameStyle, USER_NAME_STYLES, async () => {
        const records = [];
        const { id, entity } = await nameStyleEntity(lib, USER_NAME_STYLES, [field]);
        const before = jsonOf(entity, field);
        const next = edit(before);
        if ('rejected' in next) return /** @type {{ rejected: string }} */ (next);
        const owner = created(lib, id, USER_NAME_STYLES, records);
        records.push(...basedOn(entity, fieldRecords(owner, field, before, Object.keys(next).length === 0 ? undefined : next, null)));
        if (records.length > 0) await lib.store.commit(records);
        return 'ok';
    });

    /** @type {Ports['editNameStyle']} */
    async function editNameStyle(who, level, edit) {
        const lib = await libOf(who.user);
        const actor = actorOf(who);
        if ('theme' in level) return editUserField(lib, THEME_FIELD, edit);
        if ('shared' in level) {
            const { id: sharedId, world } = level.shared;
            const field = sharedField(world, sharedId);
            const done = await withOwner(lib, world, async (owner, records, commit) => {
                if (owner === null) return 'missing';
                const [entity] = await lib.entities([owner], { fields: [field], lists: [] });
                const before = /** @type {{ name: string, nameStyle: unknown } | undefined} */ (jsonOf(entity, field));
                if (!before) return 'missing';
                const next = edit(before.nameStyle);
                if ('rejected' in next) return next;
                records.push(...basedOn(entity, fieldRecords(owner, field, before, { name: before.name, nameStyle: next }, null)));
                if (records.length > 0) await commit(records);
                return 'ok';
            });
            return done;
        }
        const thing = level.thing;
        if (thing.startsWith(BOOKMARK_THING)) {
            const bookmark = thing.slice(BOOKMARK_THING.length);
            const key = BOOKMARK_NAME_STYLE + bookmark;
            const [found] = await lib.store.chatQuery('bookmarks', { ids: [BigInt(bookmark)] });
            if (!isBookmark(found)) return 'missing';
            return lib.serialized(TYPE.nameStyle, key, async () => {
                const records = [];
                const { id, entity } = await nameStyleEntity(lib, key, [NAME_STYLE_FIELD]);
                const before = jsonOf(entity, NAME_STYLE_FIELD);
                const next = edit(before);
                if ('rejected' in next) return next;
                if (isEmptyNameStyle(next)) {
                    if (id !== null) records.push({ kind: 'entityDelete', entity: id });
                } else {
                    records.push(...basedOn(entity, fieldRecords(created(lib, id, key, records), NAME_STYLE_FIELD, before, next, null)));
                }
                if (records.length > 0) await lib.store.commit(records);
                return 'ok';
            });
        }
        const [entity] = await lib.entities([BigInt(thing)], { fields: [], lists: [] });
        if (!entity) return 'missing';
        if (entity.type === TYPE.place) {
            const [at] = await lib.store.worldQuery('places', { ids: [entity.id] });
            if (!at) return 'missing';
            const done = await lib.books.editEntryById(at.book, entity.id, current => {
                const extensions = typeof current.extensions === 'object' && current.extensions !== null && !Array.isArray(current.extensions)
                    ? /** @type {Record<string, unknown>} */ (current.extensions)
                    : {};
                const next = edit(extensions.nameStyle);
                if ('rejected' in next) return next;
                const rest = { ...extensions };
                delete rest.nameStyle;
                return { ...current, extensions: isEmptyNameStyle(next) ? rest : { ...rest, nameStyle: next } };
            }, actor);
            if (typeof done === 'string') return 'missing';
            return 'undo' in done ? 'ok' : done;
        }
        if (!KINDS.has(entity.type)) return 'missing';
        const write = async () => {
            const records = [];
            const [stored] = await lib.entities([entity.id], { fields: [NAME_STYLE_FIELD], lists: [] });
            if (!stored) return 'missing';
            const before = jsonOf(stored, NAME_STYLE_FIELD);
            const next = edit(before);
            if ('rejected' in next) return next;
            const writes = TYPES_WITH_HISTORY.has(entity.type) ? historyWrites(await lib.stamper(actor, records)) : null;
            records.push(...basedOn(stored, fieldRecords(entity.id, NAME_STYLE_FIELD, before, isEmptyNameStyle(next) ? undefined : next, writes)));
            if (records.length > 0) await lib.store.commit(records);
            return /** @type {const} */ ('ok');
        };
        return entity.type === TYPE.book ? lib.books.inWorld(entity.id, write) : lib.serialized(entity.type, entity.key, write);
    }

    return {
        async readThings(user, things) {
            const lib = await libOf(user);
            const ids = things.map(t => (t.startsWith(BOOKMARK_THING) ? null : BigInt(t)));
            const read = async (/** @type {(bigint | null)[]} */ wanted) => (await lib.entities(wanted, { fields: [NAME_STYLE_FIELD], lists: [] })).map(e => (e?.damaged ? null : e));
            const entities = await read(ids);
            const places = entities.flatMap(e => (e?.type === TYPE.place ? [e.id] : []));
            /** @type {({ place: bigint, book: bigint, entry: bigint } | null)[]} */
            const at = places.length > 0 ? await lib.store.worldQuery('places', { ids: places }) : [];
            const entries = await read(at.map(found => found?.entry ?? null));
            const entryOf = new Map(at.flatMap((found, i) => (found && entries[i] ? [[found.place, { book: found.book, entry: entries[i] }]] : [])));
            // A deleted world keeps its entity, not `defined`, for existing references.
            const books = entities.flatMap(e => (e?.type === TYPE.book ? [e.id] : []));
            const resolved = books.length > 0 ? await lib.store.worldQuery('resolved', { ids: books }) : [];
            const worlds = new Set(books.filter((book, i) => resolved[i]?.id === book && resolved[i].defined));
            const bookmarks = things.flatMap(t => (t.startsWith(BOOKMARK_THING) ? [t.slice(BOOKMARK_THING.length)] : []));
            /** @type {Map<string, unknown>} */
            const bookmarkNameStyles = new Map();
            if (bookmarks.length > 0) {
                const found = await lib.store.chatQuery('bookmarks', { ids: bookmarks.map(BigInt) });
                const live = bookmarks.filter((_, i) => isBookmark(found[i]));
                const nameStyleIds = await lib.ids(TYPE.nameStyle, live.map(b => BOOKMARK_NAME_STYLE + b));
                const nameStyles = await lib.entities(nameStyleIds, { fields: [NAME_STYLE_FIELD], lists: [] });
                live.forEach((b, i) => bookmarkNameStyles.set(b, jsonOf(nameStyles[i], NAME_STYLE_FIELD)));
            }
            return things.map((thing, i) => {
                if (thing.startsWith(BOOKMARK_THING)) {
                    const b = thing.slice(BOOKMARK_THING.length);
                    return bookmarkNameStyles.has(b) ? { kind: 'bookmark', world: null, nameStyle: bookmarkNameStyles.get(b) } : null;
                }
                const e = entities[i];
                const kind = e ? KINDS.get(e.type) : undefined;
                if (!e || kind === undefined || (e.type === TYPE.book && !worlds.has(e.id))) return null;
                if (e.type === TYPE.place) {
                    const shown = entryOf.get(e.id);
                    return shown ? { kind: 'entry', world: String(shown.book), nameStyle: jsonOf(shown.entry, NAME_STYLE_FIELD) } : null;
                }
                return { kind: /** @type {import('@st/name-styles/protocol').ThingKind} */ (kind), world: e.type === TYPE.book ? thing : null, nameStyle: jsonOf(e, NAME_STYLE_FIELD) };
            });
        },
        async describe(user, thing, kind) {
            const lib = await libOf(user);
            /** @param {string} text */
            const named = text => ({ thing, text, labelKind: /** @type {const} */ ('name') });
            if (kind === 'bookmark') {
                const [row] = await lib.store.chatQuery('bookmarks', { ids: [BigInt(thing.slice(BOOKMARK_THING.length))] });
                return isBookmark(row) ? { named: named(String(row.name ?? '')), picture: null } : null;
            }
            const [entity] = await lib.entities([BigInt(thing)]);
            if (!entity) return null;
            if (entity.type === TYPE.place) {
                const [at] = await lib.store.worldQuery('places', { ids: [entity.id] });
                if (!at) return null;
                const { book } = at;
                const [label] = await lib.store.worldQuery('worldbuildingLabels', { book, entities: [entity.id] });
                if (!label) return null;
                /** @type {(string | null)[]} */
                const [picture] = await lib.store.worldQuery('worldbuildingPictures', { book, entities: [entity.id] });
                return { named: label, picture: picture ? storedImageUrl(picture) : null };
            }
            if (entity.type === TYPE.book) {
                const name = entity.values.find(v => v.field === 'name')?.text;
                const picture = entity.values.find(v => v.field === WORLD_PICTURE_FIELD)?.text;
                return { named: named(typeof name === 'string' && name ? name : entity.key), picture: picture ? storedImageUrl(picture) : null };
            }
            /** @param {StoredEntity | null | undefined} owner */
            const pictureOf = owner => {
                if (!owner) return null;
                const thumbnails = thumbnailsOf(owner, 'avatar');
                return thumbnails.thumbnail_still ?? thumbnails.thumbnail;
            };
            if (entity.type === TYPE.character) {
                const name = jsonOf(entity, FIELD.name);
                return { named: named(typeof name === 'string' ? name : ''), picture: pictureOf(entity) };
            }
            if (entity.type === TYPE.persona) {
                const name = jsonOf(entity, 'name');
                const [image] = await lib.entities(await lib.ids(TYPE.personaImage, [entity.key]));
                return { named: named(typeof name === 'string' ? name : ''), picture: pictureOf(image) };
            }
            if (entity.type === TYPE.tag || entity.type === TYPE.group) {
                const name = jsonOf(entity, FIELD.name);
                return { named: named(typeof name === 'string' ? name : ''), picture: null };
            }
            return null;
        },
        async storeImage(who, file) {
            return storeImage(who.user.directories.root, file);
        },
        async readTheme(user) {
            const { entity } = await nameStyleEntity(await libOf(user), USER_NAME_STYLES, [THEME_FIELD, MARK_FIELD]);
            return { nameStyle: jsonOf(entity, THEME_FIELD), mark: jsonOf(entity, MARK_FIELD) };
        },
        async editMark(who, edit) {
            return editUserField(await libOf(who.user), MARK_FIELD, edit);
        },
        async readShared(user, world, ids) {
            const lib = await libOf(user);
            const inWorld = world === null ? ids.map(() => undefined) : await sharedIn(lib, world, ids);
            const missing = ids.filter((_, i) => inWorld[i] === undefined);
            const inUser = missing.length > 0 ? await sharedIn(lib, null, missing) : [];
            return ids.map((id, i) => {
                const own = /** @type {{ name: string, nameStyle: unknown } | undefined} */ (inWorld[i]);
                if (own) return { id, world, name: own.name, nameStyle: own.nameStyle };
                const user = /** @type {{ name: string, nameStyle: unknown } | undefined} */ (inUser[missing.indexOf(id)]);
                return user ? { id, world: null, name: user.name, nameStyle: user.nameStyle } : null;
            });
        },
        async listShared(user, world) {
            const lib = await libOf(user);
            const { entity } = await nameStyleEntity(lib, USER_NAME_STYLES);
            const of = (/** @type {StoredEntity | null | undefined} */ owner, /** @type {string} */ prefix, /** @type {string | null} */ at) => (owner?.values ?? []).flatMap(v => {
                if (typeof v.field !== 'string' || !v.field.startsWith(prefix) || v.json === undefined) return [];
                return [{ id: v.field.slice(prefix.length), world: at, name: /** @type {string} */ (JSON.parse(v.json).name) }];
            });
            const [book] = world === null ? [null] : await lib.entities([BigInt(world)]);
            const items = [...of(book?.type === TYPE.book ? book : null, SHARED_NAME_STYLE_FIELD, world), ...of(entity, USER_SHARED_FIELD, null)];
            return items.sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
        },
        async worldFonts(user, world) {
            const [book] = await (await libOf(user)).entities([BigInt(world)]);
            return book?.type === TYPE.book ? fontsOfBook(book) : [];
        },
        editNameStyle,
        async makeShared(who, { id, world }, name) {
            const lib = await libOf(who.user);
            return withOwner(lib, world, async (owner, records, commit) => {
                const at = owner ?? created(lib, null, USER_NAME_STYLES, records);
                records.push({ kind: 'jsonValue', entity: at, field: sharedField(world, id), json: JSON.stringify({ name, nameStyle: {} }) });
                await commit(records);
                return /** @type {const} */ ('ok');
            });
        },
        async renameShared(who, { id, world }, name) {
            const lib = await libOf(who.user);
            const field = sharedField(world, id);
            return withOwner(lib, world, async (owner, records, commit) => {
                if (owner === null) return 'missing';
                const [entity] = await lib.entities([owner], { fields: [field], lists: [] });
                const before = /** @type {{ name: string, nameStyle: unknown } | undefined} */ (jsonOf(entity, field));
                if (!before) return 'missing';
                records.push(...basedOn(entity, fieldRecords(owner, field, before, { ...before, name }, null)));
                if (records.length > 0) await commit(records);
                return 'ok';
            });
        },
        async deleteShared(who, { id, world }) {
            const lib = await libOf(who.user);
            const field = sharedField(world, id);
            return withOwner(lib, world, async (owner, records, commit) => {
                if (owner === null) return 'missing';
                const [entity] = await lib.entities([owner], { fields: [field], lists: [] });
                if (jsonOf(entity, field) === undefined) return 'missing';
                await commit(basedOn(entity, [{ kind: 'valueDelete', entity: owner, field }]));
                return 'ok';
            });
        },
        async moveShared(who, { id, world }, to) {
            const lib = await libOf(who.user);
            const book = world ?? to;
            if (book === null) return 'ok';
            const from = sharedField(world, id);
            const into = sharedField(to, id);
            return lib.books.inWorld(BigInt(book), () => lib.serialized(TYPE.nameStyle, USER_NAME_STYLES, async () => {
                const records = [];
                const { id: userNameStyles } = await nameStyleEntity(lib, USER_NAME_STYLES, []);
                const fromOwner = world === null ? userNameStyles : BigInt(world);
                if (fromOwner === null) return 'missing';
                const [source] = await lib.entities([fromOwner], { fields: [from], lists: [] });
                const shared = /** @type {{ name: string, nameStyle: unknown } | undefined} */ (jsonOf(source, from));
                if (!shared) return 'missing';
                const intoOwner = to === null ? created(lib, userNameStyles, USER_NAME_STYLES, records) : BigInt(to);
                const [target] = await lib.entities([intoOwner], { fields: [into], lists: [] });
                if (jsonOf(target, into) !== undefined) return { rejected: 'A shared look with that name already exists.' };
                const fonts = to === null ? new Set() : new Set(fontsOfBook((await lib.entities([intoOwner]))[0]).map(f => f.id));
                const nameStyle = storedNameStyle(shared.nameStyle, fonts).nameStyle ?? {};
                records.push(...basedOn(source, [{ kind: 'valueDelete', entity: fromOwner, field: from }]));
                records.push(...basedOn(target, [{ kind: 'jsonValue', entity: intoOwner, field: into, json: JSON.stringify({ name: shared.name, nameStyle }) }]));
                await lib.store.commit(records);
                return 'ok';
            }));
        },
        async uploadFont(who, world, file, name) {
            const lib = await libOf(who.user);
            if (file.size > FONT_BYTES_AT_MOST) return { rejected: `Fonts can be at most ${FONT_BYTES_AT_MOST / 1024 / 1024} MB.` };
            const id = await putFont(who.user.directories.root, await fs.promises.readFile(file.path));
            if (id === null) return { rejected: 'That file isn’t a font. Use a WOFF2, WOFF, TTF or OTF file.' };
            const done = await lib.books.inWorld(BigInt(world), async () => {
                await lib.store.commit(fontRecords(BigInt(world), [{ id, name }]));
                return 'ok';
            });
            return done === 'ok' ? { id } : 'missing';
        },
    };
}

/**
 * @param {any} found row from the store's `bookmarks` query
 */
const isBookmark = found => found !== null && found !== undefined && (found.at !== null || found.root !== null);
