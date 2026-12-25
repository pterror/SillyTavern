import { FIELD } from './library-codes.js';
import { storedValues } from './entity-values.js';
import { greetingModelOf } from './greeting-items.js';

/**
 * Card greetings in card order, empty ones included: `ids[k]` is the id of `texts[k]`, last written at `written[k]`
 * (ms; null if unknown).
 * @typedef {{ ids: number[], texts: string[], written: (number | null)[], defaultIndex: number | null, name: string }} CardGreetingList
 */

/**
 * @param {import('./entity-values.js').StoredEntity} entity a character
 * @returns {CardGreetingList}
 */
export function cardGreetingListOf(entity) {
    const model = greetingModelOf(entity);
    const defaultIndex = model.greetings.findIndex(g => g.id === model.defaultId);
    return {
        ids: model.greetings.map(g => g.id),
        texts: model.greetings.map(g => g.text),
        written: model.greetings.map(g => g.written ?? null),
        defaultIndex: defaultIndex < 0 ? null : defaultIndex,
        name: storedValues(entity).values.get(FIELD.name)?.text ?? '',
    };
}
