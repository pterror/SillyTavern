/**
 * Upstream's personas as characters in the Personas list, and back.
 */
import fs from 'node:fs';
import path from 'node:path';

import { isCharacterFilename } from '../public/scripts/character-filename.js';
import { avatarFile, avatarImage, writeWithAvatar } from './character-avatars.js';
import { PNG_SIGNATURE, cardImage } from './card-image.js';
import { nativeCardMime } from './character-card-parser.js';
import { LISTS, TYPE } from './library-codes.js';
import { listsOf } from './library-engine.js';
import { serverDirectory } from './server-directory.js';
import { cardOfPersona, recordOfCharacter, statementsOfPersona } from './settings-model/personas.js';
import { PLACE_FIELD, writePlace } from './settings-places.js';
import { uuidv7 } from './util.js';

/** @typedef {import('./settings-model/personas.js').PersonaRecord} PersonaRecord */

/** Who is played in the chats of characters and groups that upstream's files name but that aren't imported yet. */
const CONNECTED_META = 'upstream_persona_connections';

const DEFAULT_IMAGE = path.join(serverDirectory, 'public/img/user-default.png');

/** @param {string} file */
async function readImage(file) {
    const bytes = await fs.promises.readFile(file);
    return avatarImage(nativeCardMime(bytes) || bytes.subarray(0, 8).equals(PNG_SIGNATURE) ? bytes : await cardImage(bytes));
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} avatar
 * @returns {Promise<bigint | null>} the character in the Personas list with this image file
 */
async function personaWith(lib, avatar) {
    const [id] = await lib.ids(TYPE.character, [avatar]);
    const found = id === null ? null : await lib.character(id);
    return found && listsOf(found).includes(LISTS.personas) ? id : null;
}

/**
 * Makes a character of each persona. One that is there already, by its image file, is left as it is.
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {{ avatar: string, record: PersonaRecord }[]} personas
 * @returns {Promise<{ ids: Map<string, bigint>, made: string[], warnings: string[] }>} `ids` and `made` by the avatars given
 */
export async function importPersonas({ lib }, directories, personas) {
    /** @type {Map<string, bigint>} */
    const ids = new Map();
    /** @type {string[]} */
    const made = [];
    /** @type {string[]} */
    const warnings = [];
    for (const { avatar, record } of personas) {
        const there = await personaWith(lib, avatar);
        if (there !== null) {
            ids.set(avatar, there);
            continue;
        }
        const [taken] = await lib.ids(TYPE.character, [avatar]);
        // The file may be the picture of a character in the recycle bin.
        const free = taken === null && isCharacterFilename(avatar) && !fs.existsSync(avatarFile(directories, avatar));
        const key = free ? avatar : `${uuidv7()}.png`;
        const own = path.join(directories.avatars, path.basename(avatar));
        const image = await readImage(fs.existsSync(own) ? own : DEFAULT_IMAGE).catch((error) => {
            warnings.push(`persona ${JSON.stringify(avatar)}: its image can't be read, so it has the default one: ${error.message}`);
            return readImage(DEFAULT_IMAGE);
        });
        const statements = statementsOfPersona(record);
        const { id } = await writeWithAvatar(lib, directories, key, image, () => lib.writeCard({ avatar: key, lists: [LISTS.personas] }, cardOfPersona(record), {
            avatarIdentityHash: image.avatarIdentityHash,
            animatedHash: image.animatedHash,
            extra: entity => (statements.length ? [{ kind: 'jsonValue', entity, field: PLACE_FIELD, json: JSON.stringify(statements) }] : []),
        }));
        if (record.lorebook !== '') {
            const book = await lib.books.find(record.lorebook);
            if (book === null) warnings.push(`persona ${JSON.stringify(avatar)}: its lorebook ${JSON.stringify(record.lorebook)} is no lorebook; left out`);
            else await lib.linkBook(id, book.id);
        }
        ids.set(avatar, id);
        made.push(avatar);
    }
    return { ids, made, warnings };
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {{ owner: import('./settings-model/personas.js').PersonaConnection, persona: string }[]} connected `persona`: its id
 * @returns {Promise<{ owner: import('./settings-model/personas.js').PersonaConnection, persona: string }[]>} those whose owner isn't in the library
 */
async function connect(store, connected) {
    const missing = [];
    for (const each of connected) {
        const { owner, persona } = each;
        const [id] = await store.lib.ids(owner.type === 'group' ? TYPE.history : TYPE.character, [owner.id]);
        if (id === null) {
            missing.push(each);
            continue;
        }
        const place =
            owner.type === 'group' ? { level: 'here', id: String(id) } : { level: 'character', id: `character:${id}` };
        await writePlace(
            store,
            place,
            {
                set: { persona },
                unless: (stated) =>
                    stated.some((s) => s.aspect === 'value' && /** @type {any} */ (s.set)?.equals === 'persona'),
            },
            { actor: null, point: { tree: id, at: null } },
        );
    }
    return missing;
}

/**
 * States on characters, and at the start of the histories that groups became, whom the user plays there.
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./settings-model/personas.js').PersonasFromUpstream['connected']} connected
 * @param {Map<string, bigint>} ids as `importPersonas` gives them
 * @param {{ later?: boolean }} [options] `later`: keep the connections of those not in the library for `connectImported`
 * @returns {Promise<string[]>} warnings
 */
export async function connectPersonas(store, connected, ids, { later = false } = {}) {
    const known = connected.flatMap(({ owner, persona }) => {
        const id = ids.get(persona);
        return id === undefined ? [] : [{ owner, persona: String(id) }];
    });
    const missing = await connect(store, known);
    if (missing.length === 0) return [];
    if (!later) return missing.map(({ owner }) => `${owner.type}:${owner.id}: not in library; whom to play there is left out`);
    await store.lib.store.commit([{ kind: 'metaValue', key: CONNECTED_META, json: JSON.stringify(missing) }]);
    return [];
}

/**
 * @param {import('./user-stores.js').UserStore} store after characters and groups are imported
 * @returns {Promise<string[]>} the owners still not in the library, as `character:<avatar>` or `group:<id>`
 */
export async function connectImported(store) {
    const [json] = await store.lib.store.meta([CONNECTED_META]);
    if (json === null || json === undefined) return [];
    const missing = await connect(store, JSON.parse(json));
    await store.lib.store.commit([{ kind: 'metaValue', key: CONNECTED_META }]);
    return missing.map(({ owner }) => `${owner.type}:${owner.id}`);
}

/**
 * The record of each character, as a persona of upstream.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint[]} ids
 * @returns {Promise<{ id: bigint, avatar: string, record: PersonaRecord, book: bigint | null }[]>} without those that
 *   are gone. `book`: the lorebook that `record` names
 */
export async function personaRecordsOf(lib, ids) {
    const [cards, links, entities] = await Promise.all([lib.cards(ids), lib.cardWorlds(ids), lib.entities(ids, { fields: [PLACE_FIELD], lists: [] })]);
    return ids.flatMap((id, i) => {
        const entity = entities[i];
        if (!entity || !cards[i]) return [];
        const json = entity.values.find(v => v.field === PLACE_FIELD)?.json;
        const lorebook = links[i]?.world;
        return [{ id, avatar: entity.key, record: recordOfCharacter(cards[i], json === undefined ? [] : JSON.parse(json), typeof lorebook === 'string' ? lorebook : ''), book: links[i]?.book ?? null }];
    });
}
