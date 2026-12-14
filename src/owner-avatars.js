import { TYPE } from './library-codes.js';
import { thumbnailsOf } from './thumbnail-urls.js';

/**
 * @typedef {import('@st/protocol').ChatOwner} ChatOwner
 * @typedef {import('@st/protocol').Avatar} Avatar
 * @typedef {import('@st/protocol').Thumbnail} Thumbnail
 */

// The image of a character that has none, as the page names it (`default_avatar`, `public/script.js`).
const DEFAULT_AVATAR = 'img/ai4.png';

const CROP = 'ext:avatar_crop';

/** @type {Avatar} */
const NONE = { images: [], collage: false };

/**
 * @param {string | null | undefined} url
 * @param {string | null | undefined} still
 * @returns {Thumbnail}
 */
const thumbnail = (url, still) => ({ url: url ?? DEFAULT_AVATAR, still: url ? still ?? null : null });

/**
 * A group's own image is one the account stored (`isValidImageUrl`, `public/scripts/group-chats.js`).
 * @param {unknown} url
 */
const ownImage = url => typeof url === 'string' && (url.startsWith('data:') || url.startsWith('user') || url.startsWith('/user'));

/**
 * @param {Record<string, any>} group as `LibraryEngine.groups` reads it
 * @returns {Avatar}
 */
function groupAvatar(group) {
    if (ownImage(group.avatar_url)) {
        const url = group.avatar_thumbnail ?? group.avatar_url;
        return { images: [{ url, still: group.avatar_thumbnail ? group.avatar_thumbnail_still ?? null : null }], collage: false };
    }
    /** @type {Record<string, string | null>} */
    const shown = group.member_thumbnails ?? {};
    /** @type {Record<string, string>} */
    const stills = group.member_thumbnails_still ?? {};
    const images = Object.entries(shown).filter(([member]) => member !== 'none').map(([member, url]) => thumbnail(url, stills[member]));
    return { images, collage: true };
}

/**
 * What each owner is drawn with, as the character list draws it (`characterThumbnail` and `getGroupAvatarView` in
 * the page): a character's thumbnail, else the default image; a group's own image, else its first members' collage;
 * a group no longer stored, no image. The images and crops are read from the store, so a reading that calls this is
 * read again when one changes.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {ChatOwner[]} owners
 * @returns {Promise<Avatar[]>} in the order of `owners`
 */
export async function avatarsOf(lib, owners) {
    const characters = [...new Set(owners.flatMap(o => ('avatar' in o ? [o.avatar] : [])))];
    const groupIds = [...new Set(owners.flatMap(o => ('group' in o ? [o.group] : [])))];
    const [found, groups] = await Promise.all([
        characters.length ? lib.entities(await lib.ids(TYPE.character, characters), { fields: [CROP], lists: [] }) : [],
        groupIds.length ? lib.groups(groupIds) : [],
    ]);
    /** @type {Map<string, Avatar>} */
    const byCharacter = new Map(characters.map((avatar, i) => {
        const { thumbnail: url, thumbnail_still: still } = thumbnailsOf(found[i], 'avatar');
        return [avatar, { images: [thumbnail(url, still)], collage: false }];
    }));
    /** @type {Map<string, Avatar>} */
    const byGroup = new Map(groupIds.map((id, i) => [id, groups[i] ? groupAvatar(groups[i]) : NONE]));
    return owners.map(o => ('avatar' in o ? byCharacter.get(o.avatar) : byGroup.get(o.group)) ?? NONE);
}
