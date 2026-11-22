import { expect, test } from 'vite-plus/test';
import type { CardView, HoverCard } from '../protocol.ts';
import { cardsFor, quotedList } from './HoverCard.tsx';

test('lists the matched keys in quotes joined by "and"', () => {
    expect(quotedList(['Ilse'], 'and')).toBe('“Ilse”');
    expect(quotedList(['Ilse', 'ledger'], 'and')).toBe('“Ilse” and “ledger”');
    expect(quotedList(['a', 'b', 'c'], 'and')).toBe('“a”, “b” and “c”');
});

test('shows a card only for the request it answers', () => {
    const card: HoverCard = {
        book: '1',
        entry: '7',
        label: { thing: '7', text: 'Ilse', labelKind: 'name' },
        picture: null,
        relations: [],
        moreRelations: 0,
        title: null,
        keys: [],
        placement: null,
        text: '',
        textCut: false,
        broughtUpBy: null,
    };
    const requested = { entries: [{ book: '1', entry: '7' }], reply: 'r' };
    const view: CardView = { requested, cards: [card] };
    expect(cardsFor(view, { entries: [{ book: '1', entry: '7' }], reply: 'r' })).toEqual([card]);
    expect(cardsFor(view, { entries: [{ book: '1', entry: '7' }], reply: null })).toBeNull();
    expect(cardsFor(view, { entries: [{ book: '1', entry: '8' }], reply: 'r' })).toBeNull();
    expect(cardsFor({ requested: null, cards: [] }, requested)).toBeNull();
    expect(cardsFor(undefined, requested)).toBeNull();
});
