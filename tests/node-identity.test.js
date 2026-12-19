import { describe, test, expect } from 'bun:test';
import { cardGreetingOf, composedFirstMessageNodeId, isProvisionalNodeId, isStoredNodeId, unstoredGreetingNodeId } from '../public/scripts/node-identity.js';
import { targetsOf } from '../src/message-counts.js';

describe('unstoredGreetingNodeId', () => {
    test('derives from cardGreetingOf: greeting_id and avatar', () => {
        expect(cardGreetingOf({ original_avatar: 'Bo.png', extra: { greeting_id: 2 } }, null)).toEqual({ greeting: 2, avatar: 'Bo.png' });
        expect(cardGreetingOf({ extra: { greeting_id: 0 } }, 'Ada.png')).toEqual({ greeting: 0, avatar: 'Ada.png' });
        expect(cardGreetingOf({ extra: {} }, 'Ada.png')).toBeNull();
        expect(cardGreetingOf({ extra: { greeting_id: 1 } }, null)).toBeNull();
        expect(unstoredGreetingNodeId({ extra: { greeting_id: 3 } }, 'Ada.png')).toBe(unstoredGreetingNodeId({ original_avatar: 'Ada.png', extra: { greeting_id: 3 } }, null));
    });

    test('depends only on the avatar and greeting id', () => {
        const ann = { name: 'Ann', mes: 'Hi', original_avatar: 'Ann.png', extra: { greeting_id: 0 } };
        const twin = { ...ann, original_avatar: 'Ann1.png' };
        expect(unstoredGreetingNodeId(ann, null)).not.toBe(unstoredGreetingNodeId(twin, null));
        expect(unstoredGreetingNodeId({ ...ann, name: 'Renamed', mes: 'Hello' }, null)).toBe(unstoredGreetingNodeId(ann, null));
        expect(unstoredGreetingNodeId({ ...ann, extra: { greeting_id: 1 } }, null)).not.toBe(unstoredGreetingNodeId(ann, null));
    });

    test('isProvisionalNodeId is true and isStoredNodeId false, as for composedFirstMessageNodeId', () => {
        const greeting = unstoredGreetingNodeId({ extra: { greeting_id: 0 } }, 'Ada.png');
        const composed = composedFirstMessageNodeId();
        for (const id of [greeting, composed]) {
            expect(isProvisionalNodeId(id)).toBe(true);
            expect(isStoredNodeId(id)).toBe(false);
        }
        expect(composedFirstMessageNodeId()).not.toBe(composed);
    });

    test('matches the keys of targetsOf in src/message-counts.js', () => {
        const swipes = [
            { node_id: null, mes: 'Hi', name: 'Ann', original_avatar: 'Ann.png', extra: { greeting_id: 0 } },
            { node_id: null, mes: 'Hi', name: 'Ann', original_avatar: 'Ann1.png', extra: { greeting_id: 0 } },
            { node_id: null, mes: 'Own', name: 'Ada', extra: { greeting_id: 4 } },
            { node_id: 'n9', mes: 'Stored', name: 'Ada', extra: { greeting_id: 4 } },
        ];
        expect(targetsOf({ swipes, avatar: 'Ada.png' }).map(t => t.key)).toEqual([
            unstoredGreetingNodeId(swipes[0], null),
            unstoredGreetingNodeId(swipes[1], null),
            unstoredGreetingNodeId({ extra: { greeting_id: 4 } }, 'Ada.png'),
            'n9',
        ]);
    });
});
