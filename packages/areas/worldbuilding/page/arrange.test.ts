import { expect, test } from 'vite-plus/test';
import type { FoundEntry, RelationOnCard } from '../protocol.ts';
import { slotAt } from './Drag.tsx';
import { whereItSits } from './Picker.tsx';
import { collapseWhitespace } from './Selection.tsx';

const rect = (left: number, top: number) => new DOMRect(left, top, 100, 50);

// Two rows of two cards: a, b over c, d.
const cells = [
    { entry: 'a', rect: rect(0, 0) },
    { entry: 'b', rect: rect(110, 0) },
    { entry: 'c', rect: rect(0, 60) },
    { entry: 'd', rect: rect(110, 60) },
];

test("drops before the first cell past the pointer's midpoint", () => {
    expect(slotAt(cells, 20, 20, 'x')).toEqual({ after: null, before: 'a' });
    expect(slotAt(cells, 80, 20, 'x')).toEqual({ after: 'a', before: 'b' });
    expect(slotAt(cells, 200, 20, 'x')).toEqual({ after: 'b', before: 'c' });
    expect(slotAt(cells, 130, 80, 'x')).toEqual({ after: 'c', before: 'd' });
    expect(slotAt(cells, 200, 200, 'x')).toEqual({ after: 'd', before: null });
    expect(slotAt(cells, 130, 80, 'c')).toEqual({ after: 'b', before: 'd' });
    expect(slotAt([], 0, 0, 'x')).toEqual({ after: null, before: null });
});

test('joins selected words into a key with collapsed whitespace', () => {
    expect(collapseWhitespace('  the Salt\n  Wives ')).toBe('the Salt Wives');
    expect(collapseWhitespace(' \n ')).toBe('');
});

const relation = (kind: string, target: string, deleted = false): RelationOnCard => ({
    kind,
    kindName: kind === '1' ? 'in' : 'owes',
    targetKey: '1',
    targetEntry: target,
    target: deleted
        ? null
        : { thing: target, text: target === '9' ? 'Saltmarrow' : 'The Pale Choir', labelKind: 'name' },
    targetDeleted: deleted,
    inUse: !deleted,
    weak: false,
});

test('locates a found entry under the grouping by its first relation', () => {
    const found: FoundEntry = {
        label: { thing: '3', text: 'The Lantern House', labelKind: 'name' },
        picture: null,
        relations: [relation('2', '8'), relation('1', '7', true), relation('1', '9')],
    };
    expect(whereItSits(found, '1')).toBe('in Saltmarrow');
    expect(whereItSits(found, '2')).toBe('owes The Pale Choir');
    expect(whereItSits(found, '5')).toBe('');
    expect(whereItSits(found, null)).toBe('');
});
