import { describe, test, expect } from '@jest/globals';
import { firstMessageView } from '../public/scripts/first-message-view.js';
import { unstoredGreetingNodeId } from '../public/scripts/node-identity.js';

const GREETING_IDS = { 'Hi': 0, 'Hi, edited': 0, 'Yo': 1 };
const greetingNodeId = alt => unstoredGreetingNodeId(alt, 'Rex.png');
const provisionalId = mes => greetingNodeId({ extra: { greeting_id: GREETING_IDS[mes] } });
const isStored = id => typeof id === 'string' && id !== '' && !id.startsWith('card:');
const isProvisional = id => typeof id === 'string' && id.startsWith('card:');

const card = mes => ({ node_id: null, mes, name: 'Rex', is_user: false, send_date: 1, extra: { greeting_id: GREETING_IDS[mes] } });
const stored = (node_id, mes, is_user = false) => ({ node_id, mes, name: is_user ? 'You' : 'Rex', is_user, send_date: 1, extra: {} });

/**
 * @param {object[]} storedFirstMessages
 * @param {object[]} unstoredGreetings
 * @param {number} shown
 */
function state(storedFirstMessages, unstoredGreetings, defaultIndex) {
    const all = [...storedFirstMessages, ...unstoredGreetings];
    return {
        first_message_swipes: { total: all.length, stored: storedFirstMessages.length, offset: 0, default_index: defaultIndex, swipes: all },
        unstored_greetings: unstoredGreetings.length ? { total: all.length, stored: storedFirstMessages.length, offset: storedFirstMessages.length, swipes: unstoredGreetings } : null,
    };
}

const page = (first, count = first ? 1 : 0) => ({ first, count, speaker: 'Rex', sendDate: 9, greetingNodeId, isStored, isProvisional });
const displayedCard = (mes, swipes = [mes]) => ({
    name: 'Rex', mes, node_id: provisionalId(mes), swipes, swipe_id: swipes.indexOf(mes),
    swipe_info: swipes.map(text => ({ node_id: provisionalId(text) })),
});

describe('firstMessageView', () => {
    test('shows the server greeting in an empty tree', () => {
        expect(firstMessageView(state([], [], 0), page(undefined))).toEqual({ kind: 'keep' });
        const view = firstMessageView(state([], [card('Hi'), card('Yo')], 1), page(undefined));
        expect(view.kind).toBe('show');
        expect(view.message).toMatchObject({ mes: 'Yo', node_id: provisionalId('Yo'), swipes: ['Hi', 'Yo'], swipe_id: 1 });
    });

    test('updates a lone card greeting after an edit, add or default change', () => {
        const edited = firstMessageView(state([], [card('Hi, edited')], 0), page(displayedCard('Hi')));
        expect(edited).toMatchObject({ kind: 'update', displayedChanged: true, updates: { mes: 'Hi, edited', swipes: ['Hi, edited'] } });

        const added = firstMessageView(state([], [card('Hi'), card('Yo')], 0), page(displayedCard('Hi')));
        expect(added).toMatchObject({ kind: 'update', displayedChanged: false, updates: { mes: 'Hi', swipes: ['Hi', 'Yo'], swipe_id: 0 } });

        const otherDefault = firstMessageView(state([], [card('Hi'), card('Yo')], 1), page(displayedCard('Hi', ['Hi', 'Yo'])));
        expect(otherDefault).toMatchObject({ kind: 'update', displayedChanged: true, updates: { mes: 'Yo', swipe_id: 1 } });

        expect(firstMessageView(state([], [card('Hi')], 0), page(displayedCard('Hi')))).toEqual({ kind: 'keep' });
    });

    test('clears the tree when its last card greeting is deleted', () => {
        expect(firstMessageView(state([], [], 0), page(displayedCard('Hi')))).toEqual({ kind: 'clear' });
    });

    test('updates only the swipes of a stored greeting', () => {
        const first = { ...stored('n1', 'hello', true), swipes: ['hello'], swipe_id: 0, swipe_info: [{ node_id: 'n1' }] };
        const view = firstMessageView(state([stored('n1', 'hello', true)], [card('Hi')], 0), page(first, 3));
        expect(view).toEqual({
            kind: 'update',
            displayedChanged: false,
            updates: {
                swipes: ['hello', 'Hi'],
                swipe_id: 0,
                swipe_info: [
                    { node_id: 'n1', name: 'You', is_user: true, is_system: false, send_date: 1, extra: {}, greeting: null },
                    { node_id: provisionalId('Hi'), name: 'Rex', is_user: false, is_system: false, send_date: 1, extra: { greeting_id: 0 }, greeting: null },
                ],
            },
        });
        expect(firstMessageView(state([stored('n1', 'hello', true)], [], 0), page(first, 3))).toEqual({ kind: 'keep' });
        expect(firstMessageView(state([], [], 0), page(first, 3))).toEqual({ kind: 'keep' });
    });

    test('keeps a card greeting followed by messages', () => {
        const first = displayedCard('Hi');
        expect(firstMessageView(state([], [card('Hi, edited')], 0), page(first, 2))).toEqual({ kind: 'keep' });
        expect(firstMessageView(state([], [], 0), page(first, 2))).toEqual({ kind: 'keep' });
        expect(firstMessageView(state([], [card('Hi'), card('Yo')], 1), page(first, 2))).toMatchObject({ kind: 'update', displayedChanged: false, updates: { swipes: ['Hi', 'Yo'], swipe_id: 0 } });
    });

    test('keeps a message the page composed', () => {
        expect(firstMessageView(state([], [card('Hi')], 0), page({ mes: 'typed', node_id: null }))).toEqual({ kind: 'keep' });
    });
});

test('keeps same-text greetings of group members as separate swipes', () => {
    const member = (avatar, id) => ({ ...card('Hi'), original_avatar: avatar, extra: { greeting_id: id } });
    const view = firstMessageView(state([], [member('Ann.png', 0), member('Ann2.png', 0)], 1), page(undefined));
    expect(view.kind).toBe('show');
    expect(view.message.swipe_info.map(info => info.node_id)).toEqual(['card:0:Ann.png', 'card:0:Ann2.png']);
    expect(view.message.node_id).toBe('card:0:Ann2.png');
});

test('updates a greeting that loses its card greeting link', () => {
    const link = { id: 3, hash: 7 };
    const first = { ...stored('n1', 'hello', true), swipes: ['hello'], swipe_id: 0, swipe_info: [{ node_id: 'n1', greeting: link }] };
    const view = firstMessageView(state([{ ...stored('n1', 'hello', true), greeting: null }], [], 0), page(first, 3));
    expect(view).toMatchObject({ kind: 'update', updates: { swipe_info: [{ node_id: 'n1', greeting: null }] } });
    expect(firstMessageView(state([{ ...stored('n1', 'hello', true), greeting: link }], [], 0), page(first, 3))).toEqual({ kind: 'keep' });
});
