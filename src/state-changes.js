/**
 * Changes to what a state holds and how it is described: for everything that follows it, or only for the line a tab is
 * on.
 */
import { AUTHOR, ChatEngine, STARTS, producedChanges } from './chat-engine.js';
import { readJson, writeJson } from './json-entities.js';
import { BOOKMARK_FIELD, TYPE } from './library-codes.js';
import { movePins } from './pins.js';
import { descriptionText, descriptionsOf, startDescribing } from './state-descriptions.js';
import { moveEdits } from './unfinished-edits.js';
import { filesFollow } from './waiting-files.js';

/**
 * `inPlace`: for everything that follows. `beside`: as a new state in its place, which only the tab's line goes through;
 * the others keep the old one. `own`: in place if no other line goes through it, else beside.
 * @typedef {'inPlace' | 'beside' | 'own'} How
 *
 * @typedef {import('./state-descriptions.js').Stores} Stores
 * @typedef {import('./state-descriptions.js').Description} Description
 *
 * `others`: how many other lines went through the state. `done`: false if they would have changed too and `how` didn't
 * say whether they should; nothing is changed then. `tree`: the history the tab is in afterwards.
 * @typedef {{ ok: true, done: boolean, others: number, tree: bigint } | { ok: false, reason: string }} Changed
 */

/**
 * @param {Stores} stores
 * @param {object} p
 * @param {bigint} p.tree
 * @param {bigint | null} p.at
 * @param {How} [p.how]
 * @param {import('./chat-engine.js').ChangeHeld} [p.change]
 * @param {(now: Description) => Description} [p.describe]
 * @param {import('./chat-engine.js').Actor} p.actor
 * @param {number} [p.author]
 * @returns {Promise<Changed>}
 */
export const changeState = (stores, p) => filesFollow(stores, p, () => stateChanged(stores, p));

/** @type {typeof changeState} */
async function stateChanged(
    stores,
    { tree, at, how, change = () => [], describe = (now) => now, actor, author = AUTHOR.user },
) {
    const { chats } = stores;
    const others = await chats.otherLines(tree, at, actor);
    if (how === undefined && others > 0) return { ok: true, done: false, others, tree };
    const isInPlace = how === 'inPlace' || (how !== 'beside' && others === 0);
    if (at === null)
        return startChanged(stores, {
            tree,
            isAsked: how === 'inPlace',
            isInPlace,
            others,
            change,
            describe,
            actor,
            author,
        });

    const [now] = await descriptionsOf(stores, [{ tree, at }]);
    const next = describe(now);
    const described = descriptionText(next) === descriptionText(now) ? undefined : descriptionText(next);
    const [node] = /** @type {string[]} */ (await chats.externalIds([at]));
    const changed = isInPlace
        ? await chats.change({ tree, at: node, change, described, actor, author })
        : await chats.changeApart({ tree, node_id: node, change, described, actor, author });
    return changed.ok ? { ok: true, done: true, others, tree } : changed;
}

/**
 * @param {Stores} stores
 * @param {{ tree: bigint, isAsked: boolean, isInPlace: boolean, others: number, actor: import('./chat-engine.js').Actor, author: number } & Required<Pick<Parameters<typeof changeState>[1], 'change' | 'describe'>>} p
 *   `isAsked`: in place even where a start like it is there already
 * @returns {Promise<Changed>}
 */
async function startChanged(stores, { tree, isAsked, isInPlace, others, change, describe, actor, author }) {
    const { chats } = stores;
    const { session } = await chats.knownActorIds(actor);
    const went = await chats.serialized(STARTS, () =>
        chats.serialized(tree, async () => {
            const path = await chats.currentPath(tree, session);
            if (path === null && !isInPlace) return { ok: /** @type {const} */ (false), reason: 'not on the path' };
            const held = await chats.stateMap(tree, null);
            const changes = producedChanges(await change(new Map(held)), held);
            const [now] = await descriptionsOf(stores, [{ tree, at: null }]);
            const next = describe(now);
            const isDescribed = descriptionText(next) === descriptionText(now);
            if (!changes.length && isDescribed) return { tree };
            const isEmpty = path?.length === 0;
            if (isAsked || (isInPlace && !isEmpty)) return inPlace();

            const state = await stateAfter(stores, tree, changes);
            const like = /** @type {bigint[]} */ (
                await chats.store.chatQuery('matchingStarts', { state, described: descriptionText(next) !== '' })
            ).filter((id) => id !== tree);
            const descriptions = await descriptionsOf(
                stores,
                like.map((id) => ({ tree: id, at: null })),
            );
            const same = like.find((_, i) => descriptionText(descriptions[i]) === descriptionText(next));
            const sessions = /** @type {{ id: bigint }[]} */ (await chats.store.chatQuery('sessionsIn', { tree }));
            if (same === undefined && isInPlace && sessions.every(({ id }) => id === session)) return inPlace();
            const to = same ?? (await chats.makeStart(state, actor, await startDescribing(stores, {}, next)));
            if (isEmpty) await enter(chats, tree, to, actor);
            else await take(stores, tree, to, /** @type {bigint[]} */ (path), actor);
            return { tree: to };

            async function inPlace() {
                const describing = await startDescribing(stores, now, next);
                await chats.commitChanges({ tree, message: null, changes, actor, author, records: describing(tree) });
                return { tree };
            }
        }),
    );
    if ('ok' in went) return went;
    if (went.tree !== tree) await chats.eraseUnused(tree);
    return { ok: true, done: true, others, tree: went.tree };
}

/**
 * @param {Stores} stores
 * @param {bigint} tree
 * @param {import('./chat-engine.js').ProducedChange[]} changes
 * @returns {Promise<{ key: string, value: string }[]>} what the start holds after them, the latest change last
 */
async function stateAfter({ chats }, tree, changes) {
    const stated = /** @type {import('./held.js').Stated[]} */ (
        await chats.store.chatQuery('stated', { tree, prefix: '' })
    );
    const state = new Map(stated.reverse().flatMap(({ field, json }) => (json === null ? [] : [[field, json]])));
    for (const { key, json } of changes) {
        state.delete(key);
        if (json !== null) state.set(key, json);
    }
    return [...state].map(([key, value]) => ({ key, value }));
}

/**
 * Puts the tab at another start, with the greeting it showed and the text typed there.
 * @param {ChatEngine} chats
 * @param {bigint} from
 * @param {bigint} to
 * @param {import('./chat-engine.js').Actor} actor
 */
async function enter(chats, from, to, actor) {
    const typedAt = await chats.endOwner({ tree: from, actor });
    const shown = await chats.cardChoice(from, await chats.knownActorIds(actor));
    await chats.serialized(to, async () => {
        const greeting = shown && ChatEngine.greetingAt(await chats.cardGreetings(to), shown) >= 0 ? shown : null;
        await chats.chooseCardGreetingNow({ tree: to, greeting, epoch: greeting?.epoch ?? 0, actor });
        /** @type {object[]} */
        const records = [];
        const who = await chats.actorIds(actor, records);
        const moved = await chats.draftMoved(typedAt, await chats.endOwner({ tree: to, actor }), who);
        if (moved.length) await chats.store.commit([...records, ...moved]);
    });
}

/**
 * Takes the tab's line to another start, with what is kept elsewhere about the messages and bookmarks that go along.
 * @param {Stores} stores
 * @param {bigint} from
 * @param {bigint} to
 * @param {bigint[]} path
 * @param {import('./chat-engine.js').Actor} actor
 */
async function take({ lib, chats }, from, to, path, actor) {
    const { moved, bookmarks } = await chats.serialized(to, () => chats.takeLine({ tree: from, to, path, actor }));
    await moveEdits(lib, from, to, moved);
    await movePins(lib, moved);
    for (const bookmark of bookmarks) {
        const field = `${BOOKMARK_FIELD}${bookmark}`;
        const statements = await readJson(lib, TYPE.bookmarkSettings, String(from), field);
        if (statements !== null) await writeJson(lib, TYPE.bookmarkSettings, String(to), field, statements);
    }
}
