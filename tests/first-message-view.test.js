import { describe, test, expect } from '@jest/globals';
import { firstMessageView } from '../public/scripts/first-message-view.js';
import { unstoredGreetingNodeId } from '../public/scripts/node-identity.js';

const GREETING_IDS = { 'Hi': 0, 'Hi, edited': 0, 'Yo': 1 };
const greetingNodeId = alt => unstoredGreetingNodeId(alt, 'Rex.png');
const provisionalId = mes => greetingNodeId({ extra: { greeting_id: GREETING_IDS[mes] } });
const isStored = id => typeof id === 'string' && id !== '' && !id.startsWith('card:');
const isProvisional = id => typeof id === 'string' && id.startsWith('card:');

const link = { id: 0, hash: 1, avatar: 'Rex.png' };
const card = (mes, index = 0, count = 2) => ({ node_id: null, mes, name: 'Rex', is_user: false, send_date: 1, extra: { greeting_id: GREETING_IDS[mes] }, sibling_index: index, sibling_count: count, greeting: link });
const stored = (node_id, mes, index = 0, count = 1) => ({ node_id, mes, name: 'Rex', is_user: false, send_date: 1, extra: {}, sibling_index: index, sibling_count: count, greeting: null });
const page = (first, count = first ? 1 : 0) => ({ first, count, greetingNodeId, isStored, isProvisional });
const shownCard = mes => ({ name: 'Rex', mes, node_id: provisionalId(mes), extra: { greeting_id: GREETING_IDS[mes] } });

describe('firstMessageView', () => {
    test('shows the opening the session shows in an empty page', () => {
        expect(firstMessageView(null, page(undefined))).toEqual({ kind: 'keep' });
        const view = firstMessageView(card('Yo', 1), page(undefined));
        expect(view).toMatchObject({ kind: 'show', message: { mes: 'Yo', node_id: provisionalId('Yo') }, place: { index: 1, count: 2 }, greeting: link });
        expect(view.message).not.toHaveProperty('sibling_index');
        expect(view.message).not.toHaveProperty('greeting');
    });

    test('shows another opening in place of a lone card greeting, or only its new place', () => {
        expect(firstMessageView(card('Hi, edited'), page(shownCard('Hi')))).toMatchObject({ kind: 'update', displayedChanged: true, message: { mes: 'Hi, edited' } });
        expect(firstMessageView(card('Yo', 1), page(shownCard('Hi')))).toMatchObject({ kind: 'update', message: { node_id: provisionalId('Yo') }, place: { index: 1, count: 2 } });
        expect(firstMessageView(stored('n30', 'Hi', 1, 3), page(shownCard('Hi')))).toMatchObject({ kind: 'update', message: { node_id: 'n30' }, place: { index: 1, count: 3 } });
        expect(firstMessageView(card('Hi', 0, 3), page(shownCard('Hi')))).toEqual({ kind: 'place', place: { index: 0, count: 3 }, nodeId: provisionalId('Hi'), greeting: link });
    });

    test('clears a lone card greeting once the tree has no opening', () => {
        expect(firstMessageView(null, page(shownCard('Hi')))).toEqual({ kind: 'clear' });
    });

    test('takes only the place of an opening the page shows a line under', () => {
        const first = { name: 'Rex', mes: 'hello', node_id: 'n1', extra: {} };
        expect(firstMessageView(stored('n1', 'hello, elsewhere', 1, 3), page(first, 3))).toEqual({ kind: 'place', place: { index: 1, count: 3 }, nodeId: 'n1', greeting: null });
        expect(firstMessageView(stored('n2', 'other'), page(first, 3))).toEqual({ kind: 'keep' });
        expect(firstMessageView(card('Hi, edited', 0, 2), page(shownCard('Hi'), 2))).toMatchObject({ kind: 'place', place: { index: 0, count: 2 } });
    });

    test('keeps a new opening being written', () => {
        expect(firstMessageView(card('Hi'), page({ name: 'Rex', mes: '', extra: {} }))).toEqual({ kind: 'keep' });
    });
});
