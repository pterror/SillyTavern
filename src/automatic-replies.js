import { REPLIES_AUTOMATIC_DELAY } from '../packages/features/replies/settings.js';
import { wireOwnerOf } from './chat-drafts.js';
import { TYPE } from './library-codes.js';
import { presentIds, replyRulesOf } from './present.js';
import { roundEvents, runningRounds, startRound } from './rounds.js';
import { DEVICE_HEADER, SESSION_HEADER } from './request-session.js';
import { pointOfSession } from './settings-places.js';
import { resolveSettingsFor, settingsContextOf } from './settings-reads.js';
import { userStore } from './user-stores.js';

/**
 * Replies that go on by themselves: while on for a tab, whoever is chosen next speaks whenever nobody has for a while.
 * @typedef {object} Automatic
 * @property {import('@st/server-ui').User} user
 * @property {string} session
 * @property {string | null} device
 * @property {bigint} tree
 * @property {bigint | null} at the message last replied to, null for the start; it waits while the tab is on a line that
 *   doesn't go through it
 */

const SHORTEST_DELAY_MS = 1000;

/** @type {Map<string, Automatic>} by session */
const automatic = new Map();

/** @param {Automatic} each */
const isOn = each => automatic.get(each.session) === each;

/**
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {Automatic} each
 * @returns {Promise<boolean>} whether the tab is on its line
 */
async function isOnLine(chats, { session, tree, at }) {
    const point = await pointOfSession(chats, session);
    if (point?.tree !== tree) return false;
    if (at === null) return true;
    const [message] = await chats.externalIds([at]);
    return message != null && chats.goesThrough(point.at, message);
}

/**
 * @param {Automatic} each
 * @param {import('./rounds.js').Generate} generate
 */
async function keepOn(each, generate) {
    const { user, session, device, tree } = each;
    const directories = /** @type {any} */ (user.directories);
    const store = await userStore(directories, user.handle);
    const { chats, lib } = store;
    const actor = { user: user.handle, session };
    while (isOn(each)) {
        const [history] = await lib.entities([tree], { fields: [], lists: [] });
        if (history?.type !== TYPE.history || history.binned) break;
        if (each.at !== null && !(await chats.stored([each.at])).has(each.at)) break;
        const landing = await chats.landingOf(tree, actor);
        const point = { tree, at: landing === null ? null : (await chats.messageIds([landing]))[0] };
        const settingsContext = await settingsContextOf(directories, { point, tab: { actsFor: session, device } });
        const { automaticDelay } = replyRulesOf(
            resolveSettingsFor(directories, settingsContext, [REPLIES_AUTOMATIC_DELAY.name]),
        );
        await new Promise((resolve) => setTimeout(resolve, Math.max(automaticDelay * 1000, SHORTEST_DELAY_MS)).unref());
        const busy = () => runningRounds(user.handle).some((round) => round.session === session);
        if (!isOn(each) || busy() || !(await isOnLine(chats, each))) continue;
        const end = await chats.endOwner({ tree, actor });
        const present = await presentIds(lib.store, { tree, at: 'message' in end ? end.message : null });
        const under = await wireOwnerOf(store, end);
        if (!present.length || !under || !isOn(each) || busy()) continue;
        each.at = 'message' in end ? end.message : null;
        const headers = new Map([
            [SESSION_HEADER, session],
            [DEVICE_HEADER, device ?? undefined],
        ]);
        const round = startRound(
            {
                user: { directories, profile: { handle: user.handle } },
                get: (name) => headers.get(name),
                body: {
                    type: 'normal',
                    history: String(tree),
                    node_id: 'message' in under ? under.message : null,
                    ...('greeting' in under ? { greeting: under.greeting } : {}),
                },
            },
            generate,
        );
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
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {string} session
 * @returns {Promise<boolean>} whether replies go on by themselves on the line the session's tab is on
 */
export async function isAutomatic(chats, session) {
    const each = automatic.get(session);
    return each !== undefined && isOnLine(chats, each);
}
