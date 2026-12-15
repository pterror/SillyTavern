import { userStore } from './user-stores.js';
import { newSessionKey } from './chat-engine.js';
import { copyTabStatements } from './settings-places.js';
import { schemaOf } from '../public/scripts/setting-schemas.js';
import { useTab } from './tab-use.js';
import { startSource } from './tab-start.js';
import { readWindow, windowHomes, writeWindow } from './windows.js';
import { ownerOfTree } from './tree-owner.js';
import { avatarsOf } from './owner-avatars.js';
import { copyTabStates, deleteTabStates } from './tab-states.js';
import { openReading } from '../engine/reads.js';

/** @typedef {import('@st/server-ui').User} User */

/** @param {User} user */
const storeOf = user => userStore(/** @type {any} */ (user.directories), user.handle);

/**
 * Whether a tab opened from another takes over the statement: not one of a single setting declared `copied: false`.
 * @param {import('./settings-cascade.js').Statement} statement
 */
const copied = (statement) => {
    const set = /** @type {any} */ (statement.set);
    return !(set && set.key === 'name' && typeof set.equals === 'string' && schemaOf(set.equals)?.copied === false);
};

/** @type {import('@st/tabs/server').Ports} */
export const tabPorts = {
    readWindow: async (user, home) => readWindow((await storeOf(user)).lib, home),
    writeWindow: async (user, home, window) => writeWindow((await storeOf(user)).lib, home, window),
    windows: async user => windowHomes((await storeOf(user)).lib),
    lastUsed: async user => startSource((await storeOf(user)).lib),
    used: async (user, home) => useTab((await storeOf(user)).lib, home),
    newSession: () => newSessionKey(),
    async forkSession(user, from) {
        const forked = await (await storeOf(user)).chats.forkSession({ from, length: 0, cursor: 0, user: user.handle });
        return forked.ok ? forked.session : null;
    },
    async copyTabStatements(user, from, to) {
        await copyTabStatements(await storeOf(user), from, to, { user: user.handle, session: to }, { keep: copied });
    },
    async copyTabState(user, from, to) {
        await copyTabStates((await storeOf(user)).lib, from, to);
    },
    async goTo(user, session, chat, go) {
        const store = await storeOf(user);
        const [tree] = await store.people.trees([chat]);
        if (tree === null || tree === undefined) return 'There is no such chat.';
        const actor = { user: user.handle, session };
        let nodeId = null;
        if (go === null) {
            if ((await store.chats.pointer(session))?.tree === tree) return null;
            nodeId = await store.chats.landingOf(tree, actor);
            if (nodeId === null) {
                // A tree it lands at the opening of: the opening it chose there last.
                const sid = await store.chats.sessionId(session);
                const chosen = sid === null ? null : await store.chats.cardChoice(sid, tree);
                const went = await store.chats.chooseCardGreeting({ tree, greeting: chosen && { card: chosen.card, id: chosen.id }, epoch: chosen?.epoch ?? 0, actor });
                return went.ok ? null : 'The tab could not go there.';
            }
        } else if ('message' in go) {
            nodeId = go.message;
        }
        const went = await store.chats.goTo({ tree, node_id: nodeId, actor });
        return went.ok ? null : went.reason ?? 'The tab could not go there.';
    },
    async deleteSession(user, session) {
        const store = await storeOf(user);
        await store.chats.deleteSession(session);
        await deleteTabStates(store.lib, session);
    },
    async named(user, session) {
        const { chats } = await storeOf(user);
        const sid = await chats.sessionId(session);
        if (sid === null) return false;
        const [stored] = await chats.store.chatQuery('sessions', { ids: [sid] });
        return typeof stored?.name === 'string';
    },
    async treeOf(user, session) {
        const here = await (await storeOf(user)).chats.pointer(session);
        return here ? String(here.tree) : null;
    },
    async chatOf(user, tree) {
        const store = await storeOf(user);
        const owner = await ownerOfTree(store, BigInt(tree));
        if (!owner) return null;
        const [names, [avatar]] = await Promise.all([store.people.owners([BigInt(tree)]), avatarsOf(store.lib, [owner])]);
        return { owner, name: names.get(BigInt(tree))?.name ?? '', avatar };
    },
    reading: () => openReading(),
};
