import { userStore } from './user-stores.js';
import { newSessionKey } from './chat-engine.js';
import { copyTabStatements, pointOfSession } from './settings-places.js';
import { schemaOf } from '../public/scripts/setting-schemas.js';
import { lastUsedTab, useTab } from './tab-use.js';
import { readWindow, windowHomes, writeWindow } from './windows.js';
import { NO_HISTORY, refusedFor } from './chat-refusals.js';
import { chatsShown, historyNamed } from './chats-shown.js';
import { beginAsked } from './point-changes.js';
import { copyTabStates, deleteTabStates } from './tab-states.js';
import { openReading } from '../engine/reads.js';

/** @typedef {import('@st/server-ui').User} User */

/** @param {User} user */
const storeOf = user => userStore(/** @type {any} */ (user.directories), user.handle);

/**
 * @param {User} user
 * @param {string} session
 * @returns {Promise<{ name: string | null, tree: bigint | null } | null>} null for one the store doesn't know
 */
async function sessionOf(user, session) {
    const { chats } = await storeOf(user);
    const id = await chats.sessionId(session);
    return id === null ? null : (await chats.store.chatQuery('sessions', { ids: [id] }))[0];
}

/**
 * A tab opened from another copies every statement except single-setting ones whose schema says `copied: false`.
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
    lastUsed: async user => lastUsedTab((await storeOf(user)).lib),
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
    async goTo(user, session, history, at) {
        const { lib, chats } = await storeOf(user);
        const tree = await historyNamed(lib, history);
        if (tree === null) return NO_HISTORY;
        const actor = { user: user.handle, session };
        const went = at === undefined ? await chats.goBackTo(tree, actor) : await chats.goTo({ tree, node_id: at, actor });
        return went.ok ? null : refusedFor(went.reason).refused;
    },
    async isAt(user, session, history, at) {
        const { chats } = await storeOf(user);
        const tree = (await sessionOf(user, session))?.tree ?? null;
        if (tree === null || String(tree) !== history) return false;
        return at === undefined || await chats.landingOf(tree, { user: user.handle, session }) === at;
    },
    async startChat(user, session, start) {
        const begun = await beginAsked({ user, actsFor: session }, start);
        return 'refused' in begun ? begun.refused : null;
    },
    async deleteSession(user, session) {
        const store = await storeOf(user);
        await store.chats.deleteSession(session);
        await deleteTabStates(store.lib, session);
    },
    named: async (user, session) => typeof (await sessionOf(user, session))?.name === 'string',
    async historyOf(user, session) {
        const tree = (await sessionOf(user, session))?.tree ?? null;
        return tree === null ? null : String(tree);
    },
    async chatOf(user, session) {
        const store = await storeOf(user);
        const point = await pointOfSession(store.chats, session);
        return point && (await chatsShown(store, [point]))[0];
    },
    reading: () => openReading(),
};
