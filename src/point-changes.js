/**
 * Changes to who is present at a point and what else it holds.
 */
import { draftOwnerOf, endDraft, wireOwnerOf } from './chat-drafts.js';
import { NO_CHARACTER, NO_MESSAGE, said } from './chat-refusals.js';
import { pointNamed } from './chats-reads.js';
import { LOREBOOK, PRESENT, lorebookKey, lorebookValue, presentJson, presentKey } from './held.js';
import { TYPE } from './library-codes.js';
import { areCharacters } from './messages-as.js';
import { presentIds } from './present.js';
import { userStore } from './user-stores.js';
import { changeWaitingFiles, filesWaiting } from './waiting-files.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {{ character: bigint, muted: boolean }} Person
 */

/** What marks a stored link; see `linkedLorebook`. */
const LINK_MARK = '\u0001';
const PRESENCE_REFUSED = Object.freeze({ refused: 'Who is present is changed by joining and leaving.' });

/**
 * What a page asks a point to hold, as it is stored.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {Record<string, unknown>} set
 * @param {string[]} [unset]
 * @returns {Promise<{ set: Record<string, unknown>, unset: string[] } | { refused: string }>}
 */
export async function heldAsked(lib, set, unset = []) {
    if ([...Object.keys(set), ...unset].some(key => key.startsWith(PRESENT))) return PRESENCE_REFUSED;
    /** @type {Record<string, unknown>} */
    const kept = {};
    const gone = [...unset];
    for (const [key, value] of Object.entries(set)) {
        if (!key.startsWith(LOREBOOK)) {
            if (typeof value === 'string' && value.startsWith(LINK_MARK)) return { refused: `Not a value for ${key}.` };
            kept[key] = value;
        } else if (value === true) {
            const id = key.slice(LOREBOOK.length);
            const [book] = /^\d+$/.test(id) ? await lib.entities([BigInt(id)], { fields: [], lists: [] }) : [];
            if (book?.type !== TYPE.book || book.binned) return { refused: 'That lorebook is gone.' };
            kept[lorebookKey(id)] = lorebookValue(id);
        } else {
            gone.push(key);
        }
    }
    return { set: kept, unset: gone };
}

/**
 * Moves what is typed at the end of `from` to the start of `tree`, unless something is typed there.
 * @param {ChatContext} from
 * @param {NonNullable<Awaited<ReturnType<typeof endDraft>>>} typed
 * @param {bigint} tree
 * @param {import('./chat-engine.js').Actor} actor
 */
async function moveDraft(from, { owner: wire, text }, tree, actor) {
    const { chats } = from.store;
    const owner = await chats.endOwner({ tree, actor });
    if (await chats.draftOf(owner) !== '') return;
    await chats.saveDraft({ tree, owner, save: { text, changes: [{ from: 0, to: 0, insert: text, deleted: '' }] }, actor });
    const left = await draftOwnerOf(from, wire);
    if (left) await chats.saveDraft({ tree: from.tree, owner: left, save: { text: '', changes: [{ from: 0, to: text.length, insert: '', deleted: text }] }, actor });
}

/**
 * Moves the files waiting at `owner` to the end the tab is at now.
 * @param {ChatContext} from
 * @param {import('./chat-drafts.js').WireDraftOwner} owner
 * @param {bigint} tree
 * @param {import('./chat-engine.js').Actor} actor
 */
async function moveFiles(from, owner, tree, actor) {
    const files = await filesWaiting(from, owner);
    const to = files.length ? await wireOwnerOf(from.store, await from.store.chats.endOwner({ tree, actor })) : null;
    if (to === null) return;
    await changeWaitingFiles({ ...from, tree }, to, { add: files });
    await changeWaitingFiles(from, owner, { remove: files.map(({ entry }) => entry.url) });
}

/**
 * Goes to the start with exactly these people and items. The start left is erased if nothing uses it.
 * @param {Pick<ViewContext, 'user' | 'actsFor'>} context
 * @param {{ people: Person[], set: Record<string, unknown> }} start
 * @param {ChatContext | null} [from] the start left, whose typed text and waiting files come along
 * @returns {Promise<Written>} outcome: the history
 */
export async function begin(context, { people, set }, from = null) {
    const { chats } = await userStore(/** @type {any} */ (context.user.directories), context.user.handle);
    const actor = { user: context.user.handle, session: context.actsFor };
    const typed = from && await endDraft(from);
    const tree = await chats.begin({ people, set, actor });
    if (from && tree !== from.tree) {
        if (typed?.text) await moveDraft(from, typed, tree, actor);
        if (typed) await moveFiles(from, typed.owner, tree, actor);
        await chats.eraseUnused(from.tree);
    }
    return { outcome: { history: String(tree) } };
}

/**
 * Goes to the start a page asks for.
 * @param {Pick<ViewContext, 'user' | 'actsFor'>} context
 * @param {import('@st/protocol').ChatStart} start
 * @returns {Promise<Written>} outcome: the history
 */
export async function beginAsked(context, { people, hold }) {
    const { lib } = await userStore(/** @type {any} */ (context.user.directories), context.user.handle);
    if (!await areCharacters(lib, people.map(person => person.character))) return { refused: NO_CHARACTER };
    const asked = await heldAsked(lib, hold);
    if ('refused' in asked) return asked;
    const chosen = new Map(people.map(({ character, muted }) => [character, { character: BigInt(character), muted }]));
    return begin(context, { people: [...chosen.values()], set: asked.set });
}

/**
 * @param {ChatContext} chat
 * @param {ViewContext} context
 * @param {string | null | undefined} at as for `pointNamed`
 * @param {(now: Person[]) => { people?: Person[], set?: Record<string, unknown>, unset?: string[] }} change `people`:
 *   everyone who is present then, in order
 * @returns {Promise<Written>} outcome: the history, when the tab went to another
 */
export async function changePoint(chat, context, at, change) {
    const { store: { chats, lib }, tree, session } = chat;
    const point = await pointNamed(chat, at);
    if (!point) return { refused: NO_MESSAGE };
    const now = (await presentIds(lib.store, point)).map(({ id, muted }) => ({ character: id, muted }));
    const { people, set = {}, unset = [] } = change(now);

    const pointer = point.at === null ? await chats.pointer(context.actsFor) : null;
    const isTabsStart = pointer?.tree === tree && pointer.at === null;
    if (isTabsStart && (people || await chats.hasFirstMessages(tree))) {
        const held = Object.entries({ ...await chats.held(tree, null), ...set });
        const others = held.filter(([key]) => !key.startsWith(PRESENT) && !unset.includes(key));
        return begin(context, { people: people ?? now, set: Object.fromEntries(others) }, chat);
    }

    const [node] = point.at === null ? [null] : await chats.externalIds([point.at]);
    const there = (people ?? []).map(({ character, muted }, i) => [presentKey(character), JSON.parse(presentJson(i, muted))]);
    const left = people ? now.filter(({ character }) => !people.some(person => person.character === character)) : [];
    return said(await chats.hold({
        tree, at: node, actor: session.actor(),
        set: { ...set, ...Object.fromEntries(there) },
        unset: [...unset, ...left.map(({ character }) => presentKey(character))],
    }));
}
