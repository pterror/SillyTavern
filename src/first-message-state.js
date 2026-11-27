import { FIELD, TYPE } from './library-codes.js';
import { storedValues } from './entity-values.js';
import { greetingModelOf } from './greeting-items.js';
import { hashGreetingText } from './greeting-ops.js';
import { greetingGroup } from './chat-engine.js';
import { avatarRefString } from './avatar-refs.js';

/**
 * A character's card greetings, for the page's list of them, in card order: `ids[k]` is the id of `texts[k]`, an empty
 * greeting's included
 * @typedef {{ ids: number[], texts: string[], defaultIndex: number | null, name: string }} CardGreetingList
 */

/**
 * @param {import('./entity-values.js').StoredEntity} entity a character's
 * @returns {CardGreetingList}
 */
export function cardGreetingListOf(entity) {
    const model = greetingModelOf(entity);
    const defaultIndex = model.greetings.findIndex(g => g.id === model.defaultId);
    return {
        ids: model.greetings.map(g => g.id),
        texts: model.greetings.map(g => g.text),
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
    return (await readCardGreetings(store, avatar)) ?? { ids: [], texts: [], defaultIndex: null, name: '' };
}

/**
 * A tree's openings for the page: around the one the session shows, and every card greeting no stored opening holds,
 * with the store's revision taken before they are read
 * @param {{ store: import('./user-stores.js').UserStore, tree: bigint, actor: import('./chat-engine.js').Actor }} p
 */
export async function firstMessageState({ store, tree, actor }) {
    const first_message_revision = store.chats.revision();
    const card = await store.chats.cardGreetings(tree);
    const segments = await store.chats.firstMessageSegments(tree, card);
    const read = (/** @type {{ offset?: number, limit?: number, unstored?: boolean }} */ range) => store.chats.firstMessageSwipes({ tree, actor, range, card, segments });
    const first_message_swipes = await read({});
    const unstoredGreetings = first_message_swipes.total > first_message_swipes.stored ? await read({ unstored: true }) : null;
    const first_message_layout = segments.map(seg => ({ group: String(seg.group), count: seg.count, greetingStored: seg.greetingStored,
        greeting: seg.card === null ? null : { id: card.ids[seg.card], avatar: card.avatars[seg.card], hash: hashGreetingText(card.greetings[seg.card].mes) } }));
    return { first_message_swipes, unstored_greetings: unstoredGreetings, first_message_layout, first_message_revision };
}

/**
 * Only the groups touched by one greeting edit, for a tree already open on a client.
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @param {bigint} card
 * @param {string} avatar
 * @param {{ id: number, text: string, hash: number }} edit
 * @param {any[]} moves
 */
export async function greetingFirstMessageEdit(store, tree, card, avatar, edit, moves) {
    const own = moves.filter(move => move.tree === tree);
    const target = String(greetingGroup(tree, card, edit.id));
    const groups = new Set([target, ...own.flatMap(move => [move.from_group, move.to_group])]);
    const changed = [];
    for (const group of groups) {
        const state = await store.lib.store.chatQuery('rootGroup', { tree, group: BigInt(group) });
        let greetingStored;
        if (group === target) {
            const [first] = state.first === null ? [] : await store.chats.decoded([(await store.chats.stored([state.first])).get(state.first)]);
            greetingStored = first?.extra?.greeting_id === edit.id && first?.mes === edit.text;
        }
        changed.push({ group, count: Number(state.count), ...(greetingStored === undefined ? {} : { greetingStored }) });
    }
    const [owner] = await store.lib.store.libraryKeys([tree]);
    const speaker = (await store.people.speakers([card])).get(card);
    const speakerFields = { name: speaker?.name ?? '', ...(tree === card ? {} : { original_avatar: avatar, force_avatar: avatarRefString(TYPE.character, avatar) }) };
    return { avatar, owner: owner?.type === TYPE.group ? { group_id: owner.key } : { avatar_url: owner?.key }, speaker: speakerFields, ...edit, groups: changed, moves: own.map(({ tree: _tree, id: _id, ...move }) => move) };
}
