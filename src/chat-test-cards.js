import { FIELD, TYPE } from './library-codes.js';
import { storedValues, valueRecords } from './entity-values.js';
import { DEFAULT_POSITION_VALUE, GREETING_LIST, greetingModelOf, greetingRecords, writtenTimes } from './greeting-items.js';
import { defaultPositionOf } from './greeting-ops.js';

/** @typedef {{ greetings: { id: number, text: string }[], defaultId: number | null, defaultEpoch?: number }} TestGreetings */

/**
 * Writes a character's greetings into a store the way the library writes a card's, for tests that open a chat engine
 * over a bare store: the character's entity when the store has none, then `model`'s greetings in its order, with its
 * default, in place of those it had; `defaultEpoch`, when given, as the card's default epoch.
 * @param {any} store
 * @param {{ id: bigint, avatar: string }} character
 * @param {TestGreetings} model
 * @param {number} [now] when the greetings are written (`greetingRecords`)
 */
export async function storeCardGreetings(store, character, model, now) {
    const [stored] = await store.libraryEntities([character.id]);
    const records = stored ? [] : [{ kind: 'entityCreate', entity: character.id, type: TYPE.character, key: character.avatar, added: 0 }];
    const was = stored ? greetingModelOf(stored) : null;
    const full = {
        greetings: model.greetings,
        defaultId: model.defaultId,
        nextId: Math.max(was?.nextId ?? 0, ...model.greetings.map(g => g.id + 1)),
        defaultEpoch: model.defaultEpoch ?? was?.defaultEpoch ?? 0,
    };
    const byId = greetingRecords(character.id, stored ?? null, full, now);
    const without = stored ? { ...stored, items: stored.items.filter((/** @type {any} */ i) => i.list !== GREETING_LIST) } : null;
    const next = stored ? storedValues(stored) : { values: new Map(), lists: new Map() };
    next.lists.delete(GREETING_LIST);
    for (const field of [FIELD.first_mes, FIELD.first_mes_item, FIELD.greeting_next_item, FIELD.greeting_default_epoch, FIELD.greeting_written, DEFAULT_POSITION_VALUE]) next.values.delete(field);
    const first = model.greetings.find(g => g.id === model.defaultId);
    if (first) {
        next.values.set(FIELD.first_mes, { text: first.text });
        next.values.set(DEFAULT_POSITION_VALUE, { json: JSON.stringify(defaultPositionOf(/** @type {any} */ (full))) });
    }
    for (const [field, value] of byId.values) next.values.set(field, value);
    if (model.defaultEpoch !== undefined) {
        if (model.defaultEpoch > 0) next.values.set(FIELD.greeting_default_epoch, { json: JSON.stringify(model.defaultEpoch) });
        else next.values.delete(FIELD.greeting_default_epoch);
    }
    records.push(...valueRecords(character.id, without, next), ...byId.records);
    await store.commit(records);
}

/**
 * A chat engine's `greetingModel` read from the store, as the library's people read it
 * @param {any} store
 * @returns {(card: bigint) => Promise<{ greetings: { id: number, text: string }[], defaultId: number | null, defaultEpoch: number } | null>}
 */
export function storedGreetingModel(store) {
    return async card => {
        const [e] = await store.libraryEntities([card]);
        if (!e || e.type !== TYPE.character) return null;
        const model = greetingModelOf(e);
        return { greetings: model.greetings.filter(g => g.text !== ''), defaultId: model.defaultId, defaultEpoch: model.defaultEpoch ?? 0 };
    };
}

/**
 * A chat engine's `greetingTimes` read from the store, as the library's people read it
 * @param {any} store
 * @returns {(cards: bigint[]) => Promise<Map<bigint, Map<number, number>>>}
 */
export function storedGreetingTimes(store) {
    return async cards => {
        const found = await store.libraryEntities(cards, { fields: [FIELD.greeting_written], lists: [] });
        return new Map(cards.map((card, i) => [card, writtenTimes(found[i]?.values.find((/** @type {any} */ v) => v.field === FIELD.greeting_written)?.json)]));
    };
}
