/**
 * What the list of swipes (`packages/features/swipes`) reads and changes: a message's swipes, a start's greetings, or
 * a character's.
 */
import { macroAuthorshipOf, scopedMacroSources } from './text-authorship.js';
import { getEngine } from '../engine/load.js';
import { allRecoveries } from './backend-asks.js';
import { tabChat } from './chat-request.js';
import { refusedFor } from './chat-refusals.js';
import { tokenizerStateFor } from './connection-counts.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { changeGreetings, writeGreeting } from './endpoints/characters.js';
import { openTokenizer } from './endpoints/tokenizers-current.js';
import { cardGreetingListOf } from './first-message-state.js';
import { hashGreetingText } from './greeting-ops.js';
import { parseTimestamp } from './timestamps.js';
import { greetingKey } from './message-counts.js';
import { scopeMacroValues } from './message-macros.js';
import { messageScopeOf } from './message-scope.js';
import { settingsContextOf } from './settings-reads.js';
import { textMatches } from './text-matches.js';
import { TOKEN_KEY_KINDS, readCount, tokenKeyHash } from './token-count-store.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('@st/swipes/server').Listed} Listed
 * @typedef {import('./user-stores.js').UserStore} UserStore
 */

const COUNTING_AT_ONCE = 2;
const WHOLE = { offset: 0, limit: Number.MAX_SAFE_INTEGER };

/** @param {ViewContext} context */
const directoriesOf = context => /** @type {import('./users.js').UserDirectoryList} */ (/** @type {any} */ (context.user.directories));

/** @param {ViewContext} context */
const storeOf = context => userStore(directoriesOf(context), context.user.handle);

/**
 * @param {Record<string, any>} entry a swipe as `ChatEngine` gives it. A greeting, and a message that stands for one, is
 *   dated by `written`, when the card got that text.
 * @returns {import('@st/swipes/server').Swipe}
 */
function swipeOf(entry) {
    const greeting = entry.greeting ? { character: String(entry.greeting.speaker), id: entry.greeting.id } : null;
    const { persona } = messageScopeOf(entry);
    const generated = macroAuthorshipOf(entry)?.generated ?? [];
    return {
        id: entry.node_id ?? greetingKey(entry.greeting),
        nodeId: entry.node_id ?? null,
        greeting,
        text: typeof entry.mes === 'string' ? entry.mes : '',
        name: typeof entry.name === 'string' ? entry.name : '',
        isUser: !!entry.is_user,
        isSystem: !!entry.is_system,
        date: 'written' in entry ? entry.written : parseTimestamp(entry.send_date) || null,
        authorship: persona === null && !generated.length ? null : { persona, generated },
    };
}

/**
 * Adds the values of the macros in each text.
 * @param {ViewContext} context
 * @param {import('./endpoints/macros.js').MacroPlace} place
 * @param {Record<string, any>[]} entries
 * @returns {Promise<import('@st/swipes/server').Swipe[]>}
 */
async function swipesOf(context, place, entries) {
    const wanted = entries.map(entry => ({ sources: scopedMacroSources(String(entry.mes ?? ''), macroAuthorshipOf(entry)), scope: messageScopeOf(entry) }));
    const keyOf = (/** @type {import('./message-scope.js').TextScope} */ { speaker, persona, user }) => JSON.stringify([speaker, persona, user]);
    const filled = await scopeMacroValues(directoriesOf(context), place, wanted);
    const byScope = new Map(filled.map(each => [keyOf(each), { values: each.values, ...(each.about ? { about: each.about } : {}) }]));
    return entries.map((entry, i) => {
        const macros = byScope.get(keyOf(wanted[i].scope));
        return macros ? { ...swipeOf(entry), macros } : swipeOf(entry);
    });
}

/**
 * @param {UserStore} store
 * @param {string} character
 * @returns {Promise<{ card: import('@st/swipes/server').ListedCard, entries: Record<string, any>[] } | null>} null
 *   without such a character
 */
async function greetingsOf({ lib }, character) {
    const entity = await lib.character(BigInt(character));
    if (!entity) return null;
    const { ids, texts, written, defaultIndex, name } = cardGreetingListOf(entity);
    return {
        card: { character, ids, greetings: texts, defaultPosition: defaultIndex },
        entries: texts.map((mes, i) => ({ name, speaker: character, is_user: false, mes, extra: { greeting_id: ids[i] }, greeting: { speaker: character, id: ids[i] }, written: written[i] })),
    };
}

/**
 * @param {ViewContext} context
 * @param {string} message
 * @returns {Promise<Listed | null>}
 */
async function swipesOfMessage(context, message) {
    const { chats } = await storeOf(context);
    const found = await chats.swipes({ node_id: message });
    if (!found) return null;
    const chat = await tabChat(context);
    return { swipes: await swipesOf(context, { chat, tab: context }, found.swipes), current: found.selected, cards: [], addsTo: null, firstMessageSwipes: null };
}

/**
 * @param {ViewContext} context
 * @returns {Promise<Listed | null>}
 */
async function swipesAtStart(context) {
    const chat = await tabChat(context);
    if (!chat) return null;
    const { store, tree, session } = chat;
    const greeters = (await store.people.greeters(tree)).map(String);
    const cards = (await Promise.all(greeters.map(character => greetingsOf(store, character)))).flatMap(found => found?.card ?? []);
    const start = await store.chats.firstMessageSwipes({ tree, actor: session.reader(), range: WHOLE });
    return {
        swipes: await swipesOf(context, { chat, point: { tree, at: null }, tab: context }, start.swipes),
        current: start.total > 0 ? start.default_index : null,
        cards: cards.filter(card => greeters.length === 1 || card.ids.length > 0),
        addsTo: greeters.length === 1 ? greeters[0] : null,
        firstMessageSwipes: null,
    };
}

/**
 * @param {ViewContext} context
 * @param {string} character
 * @returns {Promise<Listed | null>}
 */
async function swipesOfCharacter(context, character) {
    const store = await storeOf(context);
    const found = await greetingsOf(store, character);
    if (!found) return null;
    const chat = await tabChat(context);
    const isThere = chat !== null && (await store.people.greeters(chat.tree)).some(id => String(id) === character);
    const start = isThere ? await store.chats.firstMessageSwipes({ tree: chat.tree, actor: chat.session.reader(), range: WHOLE }) : null;
    return {
        swipes: await swipesOf(context, { character: BigInt(character), tab: context }, found.entries),
        current: found.card.defaultPosition,
        cards: [found.card],
        addsTo: character,
        firstMessageSwipes: start && start.swipes.map(entry => {
            const { nodeId, greeting } = swipeOf(entry);
            return { nodeId, greeting };
        }),
    };
}

/**
 * @param {ViewContext} context
 * @param {import('@st/swipes/server').TokenizerState} tokenizer from `counts.tokenizer`
 */
async function tokenizerOf(context, tokenizer) {
    const directories = directoriesOf(context);
    return openTokenizer(/** @type {import('./tokenizer-resolve.js').TokenizerState} */ (tokenizer), directories, { settingsContext: await settingsContextOf(directories, { tab: context }) });
}

/** @type {import('@st/swipes/server').Ports} */
export const swipesPorts = {
    list(context, target) {
        if ('message' in target) return swipesOfMessage(context, target.message);
        return 'greetings' in target ? swipesOfCharacter(context, target.greetings) : swipesAtStart(context);
    },
    hash: text => hashGreetingText(text),
    counts: {
        recoveries: allRecoveries,
        async tokenizer(context) {
            const directories = directoriesOf(context);
            try {
                return tokenizerStateFor(directories, await settingsContextOf(directories, { tab: context }));
            } catch (error) {
                console.warn('No connection to count with:', error instanceof Error ? error.message : error);
                return null;
            }
        },
        async stored(context, tokenizer, texts) {
            const opened = await tokenizerOf(context, tokenizer);
            const identity = await opened.identity();
            if (identity === null) return texts.map(() => null);
            return Promise.all(texts.map(text => (text === ''
                ? 0
                : readCount(directoriesOf(context), identity, tokenKeyHash(TOKEN_KEY_KINDS.TEXT, text)).catch(() => null))));
        },
        async count(context, tokenizer, texts, each) {
            const opened = await tokenizerOf(context, tokenizer);
            const counter = await opened.storedCounter();
            let next = 0;
            let stopped = false;
            const worker = async () => {
                for (let i = next++; i < texts.length && !stopped; i = next++) {
                    const text = texts[i];
                    if (!each(i, text === '' ? 0 : await counter.countText(text).catch(() => null))) stopped = true;
                    await new Promise(resolve => setImmediate(resolve));
                }
            };
            await Promise.all(Array.from({ length: COUNTING_AT_ONCE }, worker));
            await opened.writeTokenCounts();
        },
    },
    match: (query, texts) => textMatches(getEngine(), query, texts),
    async greeting(context, character, change) {
        const store = await storeOf(context);
        const result = await changeGreetings({ directories: directoriesOf(context), store, character: BigInt(character), change });
        if (result.ok) return { ok: true, ...(Number.isInteger(result.id) ? { id: result.id } : {}) };
        const reason = result.reason ?? 'The greetings changed elsewhere; reload and try again.';
        if (!Number.isInteger(result.sameId)) return { ok: false, reason };
        const { greetings } = await store.lib.greetingModel(BigInt(character));
        return { ok: false, reason, same: { id: result.sameId, position: greetings.findIndex(({ id }) => id === result.sameId) } };
    },
    async move(context, nodeId, insertAt) {
        const chat = await tabChat(context);
        if (!chat) return { ok: false, reason: 'No history is open.' };
        const moved = await chat.store.chats.placeMessage({ tree: chat.tree, node_id: nodeId, insertAt, actor: chat.session.actor() });
        return moved.ok ? { ok: true } : { ok: false, reason: refusedFor(moved.reason).refused };
    },
    async editGreeting(context, character, id, decide) {
        const edit = /** @type {(current: string) => { value: string } | { refused: string }} */ (/** @type {unknown} */ (decide));
        const actor = { user: context.user.handle, session: context.session };
        const written = await writeGreeting({ directories: directoriesOf(context), store: await storeOf(context), character: BigInt(character), id, edit, actor });
        if (typeof written === 'string' || !('change' in written)) return written;
        const optional = (/** @type {bigint | null} */ change) => (change === null ? null : String(change));
        const made = { change: optional(written.change), previous: optional(written.previous), value: written.value };
        return 'before' in written ? { ...made, before: written.before ?? null } : made;
    },
    async greetingAround(user, character, id, to, from) {
        const { lib } = await userStore(/** @type {any} */ (user.directories), user.handle);
        return lib.greetingChange(BigInt(character), id, BigInt(to), BigInt(from));
    },
    baseOf,
    mergeApart,
};
