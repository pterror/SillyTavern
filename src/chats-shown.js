/** What lists and tabs show of a chat: what its history is called, who is there, and a picture. */
import { deletedPictures, thumbnailsOfDeleted } from './deleted-pictures.js';
import { imageThumbnails } from './image-entities.js';
import { FIELD, HISTORY_PICTURE_FIELD, TYPE } from './library-codes.js';
import { presentIds } from './present.js';
import { CROP_FIELDS, thumbnailsOf } from './thumbnail-urls.js';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {import('./held.js').Point} Point
 * @typedef {import('@st/protocol').Chat} Chat
 * @typedef {import('@st/protocol').Thumbnail} Thumbnail
 * @typedef {import('@st/protocol/text').Data} Data
 */

/** `default_avatar` in public/script.js. */
const DEFAULT_PICTURE = 'img/ai4.png';

const NAMELESS = /** @type {Data} */ ('');

/** The most images a kit `Avatar` draws in one box. */
const COLLAGE = 4;

/**
 * @param {import('./thumbnail-urls.js').Thumbnails} thumbnails
 * @returns {Thumbnail | null}
 */
const thumbnail = ({ thumbnail: url, thumbnail_still: still }) => (url === null ? null : { url, still });

/**
 * @param {LibraryEngine} lib
 * @param {string} history a history's id in decimal
 * @returns {Promise<bigint | null>} null if there is none with that id, or it is in the recycle bin
 */
export async function historyNamed(lib, history) {
    const id = BigInt(history);
    const [entity] = await lib.entities([id], { fields: [], lists: [] });
    return entity?.type === TYPE.history && !entity.binned ? id : null;
}

/**
 * Characters by id with what a list shows of them. Those deleted keep their name, and their picture unless the user chose
 * otherwise. Without a picture of their own they have the default one.
 * @param {LibraryEngine} lib
 * @param {bigint[]} ids
 * @returns {Promise<Map<bigint, { name: Data, picture: Thumbnail }>>} without those whose record is damaged
 */
export async function peopleShown(lib, ids) {
    const found = ids.length ? await lib.entities(ids, { fields: [FIELD.name, ...CROP_FIELDS], lists: [] }) : [];
    const gone = ids.filter((_, i) => found[i] === null);
    /** @type {({ key: string, name: Data | null } | null)[]} */
    const erased = gone.length ? await lib.store.chatQuery('erased', { ids: gone }) : [];
    const deleted = gone.length || found.some(e => e && !e.damaged && e.binned) ? await deletedPictures(lib) : {};
    /** @type {Map<bigint, { name: Data, picture: Thumbnail }>} */
    const people = new Map();
    const pictureOf = (/** @type {import('./thumbnail-urls.js').Thumbnails | null} */ thumbnails) => (thumbnails && thumbnail(thumbnails)) ?? { url: DEFAULT_PICTURE, still: null };
    gone.forEach((id, i) => {
        if (erased[i]) people.set(id, { name: erased[i].name ?? NAMELESS, picture: pictureOf(thumbnailsOfDeleted(deleted, erased[i].key, id)) });
    });
    ids.forEach((id, i) => {
        const e = found[i];
        if (!e || e.damaged || e.type !== TYPE.character) return;
        people.set(id, {
            name: /** @type {Data | undefined} */ (e.values.find(v => v.field === FIELD.name)?.text) ?? NAMELESS,
            picture: pictureOf((e.binned ? thumbnailsOfDeleted(deleted, e.key, id) : null) ?? thumbnailsOf(/** @type {any} */ (e), 'avatar')),
        });
    });
    return people;
}

/**
 * @param {LibraryEngine} lib
 * @param {Point[]} points
 * @returns {Promise<Chat[]>} in the order of `points`
 */
export async function chatsShown(lib, points) {
    const trees = [...new Set(points.map(point => point.tree))];
    const [histories, present] = await Promise.all([
        trees.length ? lib.entities(trees, { fields: [FIELD.name, HISTORY_PICTURE_FIELD], lists: [] }) : [],
        Promise.all(points.map(point => presentIds(lib.store, point))),
    ]);
    const textOf = (/** @type {number} */ i, /** @type {number} */ field) => (histories[i]?.damaged ? null : histories[i]?.values.find(v => v.field === field)?.text || null);
    const pictures = trees.map((_, i) => textOf(i, HISTORY_PICTURE_FIELD));
    const [people, thumbnails] = await Promise.all([
        peopleShown(lib, [...new Set(present.flat().map(person => person.id))]),
        imageThumbnails(lib, TYPE.userImage, pictures.filter(key => key !== null), 'avatar'),
    ]);
    const own = new Map(trees.map((tree, i) => {
        const shown = pictures[i] === null ? undefined : thumbnails.get(/** @type {string} */ (pictures[i]));
        return [tree, { name: /** @type {Data | null} */ (textOf(i, FIELD.name)), picture: shown ? thumbnail(shown) : null }];
    }));
    return points.map(({ tree }, i) => {
        const { name, picture } = /** @type {{ name: Data | null, picture: Thumbnail | null }} */ (own.get(tree));
        const there = present[i].flatMap(({ id }) => {
            const person = people.get(id);
            return person ? [{ id: String(id), ...person }] : [];
        });
        return {
            history: String(tree),
            name,
            people: there.map(person => ({ id: person.id, name: person.name })),
            picture: picture
                ? { images: [picture], collage: false }
                : { images: there.slice(0, COLLAGE).map(person => person.picture), collage: there.length > 1 },
        };
    });
}
