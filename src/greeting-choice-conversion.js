import { SPACE } from './actor-ids.js';
import { TYPE } from './library-codes.js';
import { greetingModelOf } from './greeting-items.js';
import { greetingChoice } from './chat-engine.js';
import { applyGreetingsModelToCard } from './greeting-list.js';
import { SELECTED_GREETING_FIELD } from './tab-views.js';
import { PLACE_FIELD, SHOWN_GREETING, writePlace } from './settings-places.js';
import { hashGreetingText } from './greeting-ops.js';

const PAGE = 500;

/**
 * Every tab that chose an opening in a tree, as (session, tree).
 * @param {any} lib
 * @returns {AsyncGenerator<{ session: bigint, tree: bigint }>}
 */
async function* greetingChoosers(lib) {
    /** @type {{ session: bigint, tree: bigint } | null} */
    let last = null;
    for (;;) {
        const page = /** @type {{ session: bigint, tree: bigint }[]} */ (await lib.store.chatQuery('greetingChoosers', { limit: PAGE, ...(last === null ? {} : { afterSession: last.session, afterTree: last.tree }) }));
        yield* page;
        if (page.length < PAGE) return;
        last = page[page.length - 1];
    }
}

/**
 * A choice is read as the place among the card's greetings that have text, clamped to the last, as code before
 * greeting ids stored it.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {string} handle
 * @returns {Promise<number>} how many choices were rewritten
 */
export async function convertGreetingChoices(lib, handle) {
    const [user] = await lib.store.chatQuery('ids', { space: SPACE.user, keys: [handle] });
    if (user === null || user === undefined) return 0;
    /** @type {Map<bigint, { ids: number[], epoch: number } | null>} */
    const greetingsOf = new Map();
    const idsOf = async (/** @type {bigint} */ tree) => {
        if (!greetingsOf.has(tree)) {
            const [key] = await lib.store.libraryKeys([tree]);
            const entity = key && key.type === TYPE.character ? (await lib.entities([tree]))[0] : null;
            const model = entity ? greetingModelOf(entity) : null;
            greetingsOf.set(tree, model ? { ids: model.greetings.filter(g => g.text !== '').map(g => g.id), epoch: model.defaultEpoch ?? 0 } : null);
        }
        return greetingsOf.get(tree) ?? null;
    };
    const found = [];
    for await (const { session, tree } of greetingChoosers(lib)) {
        const choiceIndex = await lib.store.chatQuery('greetingChoice', { session, tree });
        if (choiceIndex === null || choiceIndex === undefined) continue;
        const card = await idsOf(tree);
        if (card === null) continue;
        const id = card.ids.length === 0 ? null : card.ids[Math.min(Number(choiceIndex), card.ids.length - 1)];
        found.push({ kind: 'greetingChoice', session, user, tree, index: greetingChoice(id, card.epoch) });
    }
    let rewritten = 0;
    for (let i = 0; i < found.length; i += PAGE) {
        const records = found.slice(i, i + PAGE);
        await lib.store.commit(records);
        rewritten += records.length;
    }
    return rewritten;
}

/**
 * Writes every stored first message again by the rule a first message is written by: one with a card greeting's text
 * is linked to that greeting.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {string} handle
 * @returns {Promise<number>} how many first messages changed
 */
export async function convertFirstMessageLinks(lib, chats, handle) {
    let changed = 0;
    await eachCharacter(lib, async (tree, greetings) => {
        changed += await chats.relinkStarts({ tree, greetings, actor: { user: handle } });
    });
    return changed;
}

/**
 * Writes again by the link rule each stored first message that holds a card greeting whose text isn't exactly its
 * own: one linked when the rule also matched the text without surrounding whitespace. It holds the greeting no more.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {string} handle
 * @returns {Promise<number>} how many first messages changed
 */
export async function convertTrimmedFirstMessageLinks(lib, chats, handle) {
    let changed = 0;
    await eachCharacter(lib, async (tree, greetings) => {
        const held = (/** @type {Record<string, any>} */ m) => {
            const greeting = greetings.find(g => g.id === m?.extra?.greeting_id);
            return greeting !== undefined && m.extra.greeting_hash === hashGreetingText(greeting.text) && m.mes !== greeting.text;
        };
        changed += await chats.relinkStarts({ tree, greetings, actor: { user: handle }, only: held });
    });
    return changed;
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {(tree: bigint, greetings: { id: number, text: string }[]) => Promise<void>} fn called with each character's
 *   tree and its greetings that have text
 */
async function eachCharacter(lib, fn) {
    /** @type {string | undefined} */
    let cursor;
    for (;;) {
        const page = await lib.query({ sortField: 'name', limit: PAGE, cursor, includeRows: false, includeTotal: false, includeHashes: true, includeGroups: false });
        const avatars = /** @type {{ id: string }[]} */ (page.hashRows).map(r => r.id);
        for (const avatar of avatars) {
            const entity = await lib.entity(TYPE.character, avatar);
            if (!entity) continue;
            await fn(entity.id, greetingModelOf(entity).greetings.filter(g => g.text !== ''));
        }
        if (typeof page.cursor !== 'string' || avatars.length === 0) return;
        cursor = page.cursor;
    }
}

/**
 * Collapses each card's greetings with the same text to the first copy, and moves what named a removed copy to the
 * kept one: the default, sessions' remembered greetings, tabs' shown greetings and stored openings' links.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {string} handle
 * @param {{ root: string }} directories
 * @returns {Promise<number>} how many greetings were removed
 */
export async function convertDuplicateGreetings(lib, chats, handle, directories) {
    /** @type {Map<bigint, { avatar: string, kept: Map<number, number>, epochs: [number, number] }>} */
    const changed = new Map();
    let removed = 0;
    /** @type {string | undefined} */
    let cursor;
    for (;;) {
        const page = await lib.query({ sortField: 'name', limit: PAGE, cursor, includeRows: false, includeTotal: false, includeHashes: true, includeGroups: false });
        const avatars = /** @type {{ id: string }[]} */ (page.hashRows).map(r => r.id);
        for (const avatar of avatars) {
            const entity = await lib.entity(TYPE.character, avatar);
            if (!entity) continue;
            const model = greetingModelOf(entity);
            const first = new Map();
            /** @type {Map<number, number>} */
            const kept = new Map();
            for (const g of model.greetings) {
                if (first.has(g.text)) kept.set(g.id, first.get(g.text));
                else first.set(g.text, g.id);
            }
            if (!kept.size) continue;
            const greetings = model.greetings.filter(g => !kept.has(g.id));
            const defaultId = model.defaultId === null ? null : kept.get(model.defaultId) ?? model.defaultId;
            const [card] = /** @type {any[]} */ (await lib.cards([avatar]));
            applyGreetingsModelToCard(card, { greetings: greetings.map(g => g.text), defaultIndex: defaultId === null ? null : greetings.findIndex(g => g.id === defaultId) });
            await lib.writeCard(directories, avatar, JSON.stringify(card), { greetings: { greetings, defaultId, nextId: model.nextId } });
            const after = await lib.greetingModel(avatar);
            changed.set(entity.id, { avatar, kept, epochs: [model.defaultEpoch ?? 0, after.defaultEpoch ?? 0] });
            removed += kept.size;
            const edits = [];
            for (const { message, stored } of await chats.firstMessages(entity.id)) {
                const from = kept.get(message?.extra?.greeting_id);
                if (from !== undefined) edits.push({ node_id: chats.externalId(stored), patch: { extra: { ...message.extra, greeting_id: from } } });
            }
            if (edits.length) await chats.editMessages({ tree: entity.id, treeSpeaker: null, edits, actor: { user: handle } });
        }
        if (typeof page.cursor !== 'string' || avatars.length === 0) break;
        cursor = page.cursor;
    }
    if (!changed.size) return 0;

    const [user] = await lib.store.chatQuery('ids', { space: SPACE.user, keys: [handle] });
    const choices = [];
    for await (const { session, tree } of greetingChoosers(lib)) {
        const card = changed.get(tree);
        if (!card || user === null || user === undefined) continue;
        const chosen = await chats.cardChoice(session, tree);
        if (chosen === null || chosen.epoch !== card.epochs[0]) continue;
        const id = card.kept.get(chosen.id) ?? chosen.id;
        if (id === chosen.id && card.epochs[0] === card.epochs[1]) continue;
        choices.push({ kind: 'greetingChoice', session, user, tree, index: greetingChoice(id, card.epochs[1]) });
    }
    for (let i = 0; i < choices.length; i += PAGE) await lib.store.commit(choices.slice(i, i + PAGE));

    const byAvatar = new Map([...changed.values()].map(c => [c.avatar, c.kept]));
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(TYPE.tabView, after, PAGE);
        const records = [];
        for (const view of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) {
            for (const v of view?.values ?? []) {
                if (typeof v.field !== 'string' || !v.field.startsWith(SELECTED_GREETING_FIELD) || v.json === undefined) continue;
                const selectedGreeting = JSON.parse(v.json);
                const id = byAvatar.get(v.field.slice(SELECTED_GREETING_FIELD.length))?.get(selectedGreeting?.id);
                if (id !== undefined) records.push({ kind: 'jsonValue', entity: /** @type {any} */ (view).id, field: v.field, json: JSON.stringify({ ...selectedGreeting, id }) });
            }
        }
        if (records.length) await lib.store.commit(records);
        for (const view of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) {
            const json = view?.values.find(v => v.field === PLACE_FIELD)?.json;
            const overrides = json === undefined ? {} : JSON.parse(json)?.overrides ?? {};
            /** @type {Record<string, unknown>} */
            const set = {};
            for (const [name, shown] of Object.entries(overrides)) {
                if (!name.startsWith(SHOWN_GREETING)) continue;
                const id = byAvatar.get(name.slice(SHOWN_GREETING.length))?.get(/** @type {any} */ (shown)?.id);
                if (id !== undefined) set[name] = { ...(shown), id };
            }
            if (view && Object.keys(set).length) await writePlace({ lib, chats }, { level: 'tab', id: view.key }, { set }, { actor: null });
        }
        if (!more || entities.length === 0) break;
        after = entities[entities.length - 1].key;
    }
    return removed;
}
