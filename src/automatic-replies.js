import { peopleOfTree, presentIn } from './present.js';
import { roundEvents, runningRounds, startRound } from './rounds.js';
import { DEVICE_HEADER, SESSION_HEADER } from './request-session.js';
import { userStore } from './user-stores.js';

/**
 * Replies that go on by themselves: while on for a tab, whoever is chosen next speaks whenever nobody has for a while.
 * @typedef {object} Automatic
 * @property {import('@st/server-ui').User} user
 * @property {string} session
 * @property {string | null} device
 * @property {bigint} tree the chat it is for; it waits while the tab is in another
 */

const SHORTEST_DELAY_MS = 1000;

/** @type {Map<string, Automatic>} by session */
const automatic = new Map();

/** @param {Automatic} each */
const isOn = each => automatic.get(each.session) === each;

/**
 * @param {Automatic} each
 * @param {import('./rounds.js').Generate} generate
 */
async function keepOn(each, generate) {
    const { user, session, device, tree } = each;
    const directories = /** @type {any} */ (user.directories);
    const { chats, lib } = await userStore(directories, user.handle);
    while (isOn(each)) {
        const owner = (await peopleOfTree(lib, tree))?.owner;
        if (!owner) break;
        const { people, automaticDelay } = await presentIn(lib, owner, { shown: true });
        await new Promise(resolve => setTimeout(resolve, Math.max(automaticDelay * 1000, SHORTEST_DELAY_MS)).unref());
        const busy = () => runningRounds(user.handle).some(round => round.session === session);
        if (!isOn(each) || !people.length || busy() || (await chats.pointer(session))?.tree !== tree) continue;
        const at = await chats.landingOf(tree, { user: user.handle, session });
        if (!isOn(each) || busy()) continue;
        const headers = new Map([[SESSION_HEADER, session], [DEVICE_HEADER, device ?? undefined]]);
        const round = startRound({
            user: { directories, profile: { handle: user.handle } },
            get: name => headers.get(name),
            body: { type: 'normal', node_id: at, ...(owner.groupId === null ? { character_avatar: owner.avatar } : { group_id: owner.groupId }) },
        }, generate);
        await round.done;
        // The next would fail the same way, over and over.
        if (round.failed) break;
    }
}

roundEvents.on('stopped', round => {
    if (automatic.delete(round.session)) roundEvents.emit('changed', round);
});

/**
 * @param {Automatic} each
 * @param {import('./rounds.js').Generate} generate
 * @param {() => void} ended called when it ends on its own
 */
export function startAutomatic(each, generate, ended) {
    automatic.set(each.session, each);
    keepOn(each, generate).catch(error => console.error('Automatic replies ended:', error)).finally(() => {
        if (!isOn(each)) return;
        automatic.delete(each.session);
        ended();
    });
}

/** @param {string} session */
export function stopAutomatic(session) {
    automatic.delete(session);
}

/**
 * @param {string} session
 * @param {bigint} tree
 */
export const isAutomatic = (session, tree) => automatic.get(session)?.tree === tree;
