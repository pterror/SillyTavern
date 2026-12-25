/**
 * Upstream's groups as histories: a group's members are present from the start of one, and its settings are stated there.
 */
import path from 'node:path';

import { normalizeFav } from '../public/scripts/hash-utils.js';
import { FIELD, HISTORY_PICTURE_FIELD, TYPE } from './library-codes.js';
import { startOf, statementKey } from './held.js';
import { userImageKey } from './image-entities.js';
import { singles } from './settings-cascade.js';
import { userImageFile } from './user-image-path.js';

/** By upstream's `activation_strategy`. */
const CHOOSING = Object.freeze(['natural', 'list', 'manual', 'pooled']);
/** By upstream's `generation_mode`: swap, append, append with the muted ones. */
const DEFINITIONS = Object.freeze(['speaker', 'unmuted', 'everyone']);

const textIn = (/** @type {unknown} */ value) => (typeof value === 'string' ? value : undefined);

/**
 * @param {Record<string, any>} group
 * @returns {Record<string, unknown>} values of settings, without those the file doesn't have
 */
export function settingsOfGroup(group) {
    const delay = Number(group.auto_mode_delay);
    return Object.fromEntries(Object.entries({
        'replies/choosing': CHOOSING[group.activation_strategy],
        'replies/allow_self': typeof group.allow_self_responses === 'boolean' ? group.allow_self_responses : undefined,
        'replies/definitions': DEFINITIONS[group.generation_mode],
        'replies/definitions_prefix': textIn(group.generation_mode_join_prefix),
        'replies/definitions_suffix': textIn(group.generation_mode_join_suffix),
        'replies/automatic_delay': group.auto_mode_delay !== undefined && delay > 0 ? delay : undefined,
    }).filter(([, value]) => value !== undefined));
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {Record<string, any>} group as `normalizeGroupRecord` gives it, with an `id`
 * @param {{ dateAdded: number, actor: import('./world-info-engine.js').Actor }} options
 * @returns {Promise<{ history: bigint, made: boolean, warnings: string[] }>} `made`: false if there is a history with the group's id as
 *   its key, which is left as it is
 */
export function importGroup({ lib, chats }, directories, group, { dateAdded, actor }) {
    return lib.serialized(TYPE.history, group.id, async () => {
        const [there] = await lib.ids(TYPE.history, [group.id]);
        if (there !== null) return { history: there, made: false, warnings: [] };
        /** @type {string[]} */
        const warnings = [];

        const avatars = [...new Set(/** @type {unknown[]} */ (Array.isArray(group.members) ? group.members : []).map(String))];
        const muted = new Set(Array.isArray(group.disabled_members) ? group.disabled_members.map(String) : []);
        const ids = await lib.ids(TYPE.character, avatars);
        const people = avatars.flatMap((avatar, i) => {
            const character = ids[i];
            if (character === null) warnings.push(`no character with the avatar ${avatar}, a member`);
            return character === null ? [] : [{ character, muted: muted.has(avatar) }];
        });

        const image = typeof group.avatar_url === 'string' && group.avatar_url !== '' ? group.avatar_url : null;
        const file = image && userImageFile(directories, userImageKey(image));
        const picture = file ? userImageKey(path.relative(directories.root, file)) : null;
        const known = picture !== null && (await lib.ids(TYPE.userImage, [picture]))[0] !== null;
        if (image && !known) warnings.push(`its picture ${JSON.stringify(image.slice(0, 200))} isn't among the user's images`);

        const history = lib.nextId++;
        /** @type {object[]} */
        const records = [];
        const by = await chats.actorIds(actor, records);
        const stated = [...startOf(people), ...singles(settingsOfGroup(group)).map(statement => ({ key: statementKey(statement), value: JSON.stringify(statement) }))];
        await lib.store.commit([
            ...records,
            { kind: 'entityCreate', entity: history, type: TYPE.history, key: group.id, added: dateAdded },
            ...(textIn(group.name) ? [{ kind: 'textValue', entity: history, field: FIELD.name, text: group.name }] : []),
            ...(known ? [{ kind: 'textValue', entity: history, field: HISTORY_PICTURE_FIELD, text: picture }] : []),
            ...(normalizeFav(group.fav) ? [{ kind: 'fav', entity: history, fav: true }] : []),
            ...stated.map(({ key, value }) => ({
                kind: 'stateChange', id: chats.next.change++, tree: history, time: chats.now(), author: 0, key, value, user: by.user,
                ...(by.session === null ? {} : { session: by.session }),
            })),
        ]);
        return { history, made: true, warnings };
    });
}
