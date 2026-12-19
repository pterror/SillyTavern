import { describe, test, expect } from 'bun:test';
import { applyGreetingsModelToCard, cardToGreetingsModel } from '../src/greeting-list.js';
import { readFromV2 } from '../src/character-card-normalize.js';

const cardWith = (firstMes, alternates) => ({
    name: 'Test',
    first_mes: firstMes,
    data: { name: 'Test', first_mes: firstMes, alternate_greetings: [...alternates] },
});

describe('applyGreetingsModelToCard', () => {
    test('writes the default to first_mes and data.first_mes', () => {
        const card = cardWith('old default', ['alt one']);
        applyGreetingsModelToCard(card, { greetings: ['new default', 'alt one'], defaultIndex: 0 });

        expect(card.first_mes).toBe('new default');
        expect(card.data.first_mes).toBe('new default');
    });

    test('keeps an edited default through readFromV2', () => {
        const card = cardWith('old default', ['alt one', 'alt two']);
        applyGreetingsModelToCard(card, { greetings: ['edited default', 'alt one', 'alt two'], defaultIndex: 0 });

        readFromV2(card);
        expect(card.first_mes).toBe('edited default');
        expect(cardToGreetingsModel(card).greetings).toEqual(['edited default', 'alt one', 'alt two']);
    });

    test('writes a promoted default to both first_mes fields and the rest to alternate_greetings', () => {
        const card = cardWith('was default', ['promote me']);
        applyGreetingsModelToCard(card, { greetings: ['was default', 'promote me'], defaultIndex: 1 });

        expect(card.first_mes).toBe('promote me');
        expect(card.data.first_mes).toBe('promote me');
        expect(card.data.alternate_greetings).toEqual(['was default']);
    });

    test('empties both first_mes fields for defaultIndex null', () => {
        const card = cardWith('was default', ['alt one']);
        applyGreetingsModelToCard(card, { greetings: ['was default', 'alt one'], defaultIndex: null });

        expect(card.first_mes).toBe('');
        expect(card.data.first_mes).toBe('');
        expect(card.data.alternate_greetings).toEqual(['was default', 'alt one']);
    });
});
