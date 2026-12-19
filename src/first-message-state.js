import { FIELD, TYPE } from './library-codes.js';
import { storedValues } from './entity-values.js';
import { greetingModelOf } from './greeting-items.js';

/**
 * Card greetings in card order, empty ones included: `ids[k]` is the id of `texts[k]`, last written at `written[k]`
 * (ms; null if unknown).
 * @typedef {{ ids: number[], texts: string[], written: (number | null)[], defaultIndex: number | null, name: string }} CardGreetingList
 */

/**
 * @param {import('./entity-values.js').StoredEntity} entity a character
 * @returns {CardGreetingList}
 */
export function cardGreetingListOf(entity) {
    const model = greetingModelOf(entity);
    const defaultIndex = model.greetings.findIndex(g => g.id === model.defaultId);
    return {
        ids: model.greetings.map(g => g.id),
        texts: model.greetings.map(g => g.text),
        written: model.greetings.map(g => g.written ?? null),
        defaultIndex: defaultIndex < 0 ? null : defaultIndex,
        name: storedValues(entity).values.get(FIELD.name)?.text ?? '',
    };
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {string} avatar
 * @returns {Promise<CardGreetingList | null>}
 */
export async function readCardGreetings(store, avatar) {
    try {
        const entity = await store.lib.entity(TYPE.character, avatar);
        return entity ? cardGreetingListOf(entity) : null;
    } catch (error) {
        console.error(`Error reading card greetings for "${avatar}":`, error);
        return null;
    }
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {string} avatar
 * @returns {Promise<CardGreetingList>}
 */
export async function cardGreetingsOf(store, avatar) {
    return (await readCardGreetings(store, avatar)) ?? { ids: [], texts: [], written: [], defaultIndex: null, name: '' };
}

/**
 * The tree's default opening with its index and the card greeting it came from (`greeting`). `first_message_revision`
 * is read before the opening; `first_message` is null when the tree has no openings.
 * @param {{ store: import('./user-stores.js').UserStore, tree: bigint, actor: import('./chat-engine.js').Actor }} p
 */
export async function firstMessageState({ store, tree, actor }) {
    const first_message_revision = store.chats.revision();
    const openings = await store.chats.firstMessageSwipes({ tree, actor, range: { limit: 1 } });
    const entry = openings.total > 0 ? openings.swipes[0] : undefined;
    const first_message = entry ? { ...entry, greeting: entry.greeting ?? null, sibling_index: openings.default_index, sibling_count: openings.total } : null;
    return { first_message, first_message_revision };
}

/**
 * Owner of `tree` in page terms: `group_id` or `avatar_url`.
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @returns {Promise<{ group_id: string } | { avatar_url: string }>}
 */
export async function greetingEditOwner(store, tree) {
    const [owner] = await store.lib.store.libraryKeys([tree]);
    return owner?.type === TYPE.group ? { group_id: owner.key } : { avatar_url: owner?.key };
}
