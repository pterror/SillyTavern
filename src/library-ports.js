import * as v from 'valibot';

import { along } from '@st/characters/protocol';
import { LISTS } from './library-codes.js';
import { deleteCharacters, emptyBin, emptyFromBin, insideBin, lastErased, listBin, restoreFromBin } from './bin.js';
import { linkedShown, linkedTo } from './linked-to-characters.js';
import { userStore } from './user-stores.js';

/** @typedef {import('@st/server-ui').User} User */
/** @typedef {import('@st/bin/protocol').Thing} NamedThing ids as decimal strings */

/**
 * @param {User} user
 * @returns {import('./users.js').UserDirectoryList}
 */
const directoriesOf = user => /** @type {any} */ (user.directories);

/** @param {User} user */
const storeOf = user => userStore(directoriesOf(user), user.handle);

/**
 * @param {NamedThing} thing
 * @returns {import('./bin.js').Thing}
 */
const thingOf = thing => ('entity' in thing ? { entity: BigInt(thing.entity) } : { message: BigInt(thing.message) });

/**
 * @param {import('@st/characters/protocol').Along} along
 * @returns {import('./bin.js').Along}
 */
const alongOf = ({ states, lorebooks, ...groups }) => ({
    ...groups,
    states: states.map(({ history, at }) => ({ history: BigInt(history), at })),
    lorebooks: lorebooks.map(BigInt),
});

/**
 * @param {unknown} given as `along` of the `characters.delete` action
 * @returns {import('./bin.js').Along | undefined | null} undefined if left out; null if it isn't one
 */
export function alongAsked(given) {
    const { success, output } = v.safeParse(v.optional(along), given);
    return success ? output && alongOf(output) : null;
}

/** @type {import('@st/bin/server').Ports} */
export const binPorts = {
    list: async (user, page) => listBin(await storeOf(user), page),
    erased: async user => lastErased((await storeOf(user)).lib),
    contents: async (user, thing, { after, limit }) => insideBin(await storeOf(user), thingOf(thing), { after: after && thingOf(after), limit }),
    restore: async (user, thing) => restoreFromBin(await storeOf(user), thingOf(thing)),
    async undoMessages(user, actsFor, { history, binned, cut }) {
        const store = await storeOf(user);
        const restored = binned === null ? 'ok' : await restoreFromBin(store, thingOf(binned));
        if (restored !== 'ok' || cut === null) return restored;
        const back = await store.chats.undoCut({ tree: BigInt(history), ...cut, actor: { user: user.handle, session: actsFor } });
        return back.ok ? 'ok' : 'apart';
    },
    empty: async (user, thing) => emptyFromBin(await storeOf(user), directoriesOf(user), thingOf(thing)),
    emptyAll: async user => emptyBin(await storeOf(user), directoriesOf(user)),
};

/**
 * @param {{ historiesDeleted: (user: User, histories: string[]) => Promise<void> }} o
 * @returns {Pick<import('@st/characters/server').Ports, 'delete' | 'linked' | 'list'>}
 */
export const characterPorts = ({ historiesDeleted }) => ({
    async delete(user, session, { characters, along, keepPictures }) {
        const store = await storeOf(user);
        const [only] = characters.length === 1 ? await store.lib.rows(characters.map(BigInt)) : [];
        const name = only ? /** @type {any} */ (String(only.item.name ?? '')) : null;
        const done = await deleteCharacters(store, directoriesOf(user), characters.map(BigInt), {
            along: along && alongOf(along),
            keepPictures,
            actor: { user: user.handle, session },
        });
        if ('missing' in done) return done.missing === 'along' ? 'along gone' : 'character gone';
        const linked = done.linked && linkedShown(done.linked, new Set(characters).size);
        if (!('histories' in done)) return { done: false, linked, name };
        await historiesDeleted(user, done.histories.map(String));
        return { done: true, linked, name };
    },
    async linked(user, characters) {
        const ids = [...new Set(characters)].map(BigInt);
        return linkedShown(await linkedTo((await storeOf(user)).lib, ids), ids.length);
    },
    async list(user, character, lists) {
        const { lib } = await storeOf(user);
        const id = BigInt(character);
        if (await lib.character(id, { fields: [], lists: [] }) === null) return false;
        await lib.setLists(id, lists.map(list => LISTS[list]));
        return true;
    },
});
