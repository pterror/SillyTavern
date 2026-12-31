import { previewOf } from '@st/recent-history/server';
import { tagSortOf } from './tag-ports.js';
import { textsPorts } from './texts-ports.js';
import { userStore } from './user-stores.js';

// More than the lines the card gives it can show.
const LAST_MAX = 400;
const ENDS_PAGE = 16;

/**
 * The latest message where `character` is, skipping starts nothing was written after.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {bigint} character
 * @returns {Promise<import('@st/characters/protocol').HoverCard['last']>}
 */
async function lastWritten(chats, character) {
    /** @type {string | null} */
    let before = null;
    do {
        /** @type {{ rows: import('./chat-engine.js').ListRow[], next: string | null }} */
        const page = await chats.ends({ of: { character }, before, limit: ENDS_PAGE });
        const found = page.rows.find(({ message }) => message !== null);
        if (found) {
            const { name, mes } = /** @type {any} */ (found.message);
            return { name: name ?? '', text: previewOf(mes ?? '', LAST_MAX), date: found.time };
        }
        before = page.next;
    } while (before !== null);
    return null;
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('@st/server-ui').ViewContext | null} tab
 * @param {bigint} character
 */
async function tagsOf({ tags }, tab, character) {
    const ids = (await tags.tagIdsFor([character]))[String(character)] ?? [];
    if (ids.length === 0) return [];
    const page = await tags.query({ sort: /** @type {any} */ (tab ? await tagSortOf(tab) : 'manual'), ids, pageSize: ids.length, cursor: null });
    if (page === 'invalid-cursor') return [];
    return /** @type {any[]} */ (page.rows)
        .filter(tag => tag.is_hidden_on_character_card !== true)
        .map(({ id, name, thing }) => ({ id, name: typeof name === 'string' ? name : id, thing: String(thing) }));
}

/** @type {import('@st/characters/server').Ports['card']} */
export async function hoverCard(user, tab, character) {
    const { lib, chats } = await userStore(/** @type {any} */ (user.directories), user.handle);
    const id = BigInt(character);
    const [entity, [found]] = await Promise.all([lib.character(id), lib.cardsWith([id], ['creator_notes'], { shown: true })]);
    if (!entity || !found) return null;
    const [tags, last, names] = await Promise.all([
        tagsOf(lib, tab, id),
        lastWritten(chats, id),
        tab && textsPorts.names(tab, { character, speaker: null, persona: null, user: null }),
    ]);
    const { card } = found;
    return {
        name: /** @type {any} */ (String(card.data?.name ?? card.name ?? '')),
        file: entity.key,
        tags: /** @type {any} */ (tags),
        last,
        notes: /** @type {any} */ (String(card.data?.creator_notes ?? '')),
        names,
    };
}
