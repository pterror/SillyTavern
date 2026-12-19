import { describe, test, expect } from 'bun:test';
import { emptySelection, isSelected, setOne, setRange, setAll, isEverything, isEmpty, countSelection, selectionToWire } from '../public/scripts/bulk-selection.js';

const LIST = { filter: { includeGroups: true }, sort: { field: 'name', order: 'asc' } };

describe('bulk-selection', () => {
    test('setOne: adds picked rows to include with an exact count', () => {
        const selection = emptySelection();
        setOne(selection, 'a.png', 0, true);
        setOne(selection, 'b.png', 1, true);
        setOne(selection, 'a.png', 0, false);
        expect(isSelected(selection, 'a.png', 0)).toBe(false);
        expect(isSelected(selection, 'b.png', 1)).toBe(true);
        expect(countSelection(selection, 100)).toEqual({ count: 1, approx: false });
        expect(selectionToWire(selection, LIST)).toEqual({ query: undefined, all: false, ranges: [], excludeRanges: [], include: ['b.png'], exclude: [] });
    });

    test('setRange: merges adjacent ranges and counts approximately', () => {
        const selection = emptySelection();
        setRange(selection, 10, 5, true);
        setRange(selection, 11, 20, true);
        expect(selection.ranges).toEqual([[5, 20]]);
        expect(isSelected(selection, 'x.png', 15)).toBe(true);
        expect(isSelected(selection, 'x.png', 21)).toBe(false);
        expect(countSelection(selection, 100)).toEqual({ count: 16, approx: true });
    });

    test('setOne: deselecting inside a range adds to exclude, reselecting removes it', () => {
        const selection = emptySelection();
        setRange(selection, 0, 9, true);
        setOne(selection, 'c.png', 3, false);
        expect(isSelected(selection, 'c.png', 3)).toBe(false);
        expect(selection.exclude.has('c.png')).toBe(true);
        setOne(selection, 'c.png', 3, true);
        expect(isSelected(selection, 'c.png', 3)).toBe(true);
        expect(selection.exclude.size).toBe(0);
        expect(selection.include.size).toBe(0);
    });

    test('setRange: drops include entries inside the range', () => {
        const selection = emptySelection();
        setOne(selection, 'in.png', 4, true);
        setOne(selection, 'out.png', 50, true);
        setRange(selection, 0, 9, true);
        expect(selection.include.has('in.png')).toBe(false);
        expect(selection.include.has('out.png')).toBe(true);
        setRange(selection, 0, 9, false);
        expect(selection.ranges).toEqual([]);
        expect(isSelected(selection, 'in.png', 4)).toBe(false);
    });

    test('setAll: combines with excludeRanges, include and exclude', () => {
        const selection = emptySelection();
        setAll(selection, true);
        expect(isEverything(selection)).toBe(true);
        setRange(selection, 0, 4, false);
        setOne(selection, 'back.png', 2, true);
        setOne(selection, 'gone.png', 30, false);
        expect(isEverything(selection)).toBe(false);
        expect(isSelected(selection, 'x.png', 1)).toBe(false);
        expect(isSelected(selection, 'back.png', 2)).toBe(true);
        expect(isSelected(selection, 'gone.png', 30)).toBe(false);
        expect(isSelected(selection, 'y.png', 40)).toBe(true);
        expect(countSelection(selection, 100)).toEqual({ count: 100 - 5 - 1 + 1, approx: true });
        expect(selectionToWire(selection, LIST)).toEqual({ query: LIST, all: true, ranges: [], excludeRanges: [[0, 4]], include: ['back.png'], exclude: ['gone.png'] });
    });

    test('isEmpty: true for emptySelection and after setAll(false)', () => {
        const selection = emptySelection();
        expect(isEmpty(selection)).toBe(true);
        setAll(selection, true);
        expect(isEmpty(selection)).toBe(false);
        setAll(selection, false);
        expect(isEmpty(selection)).toBe(true);
        expect(isSelected(selection, 'a.png', 0)).toBe(false);
    });

    test('setOne: keeps a row with a NaN index in include', () => {
        const selection = emptySelection();
        setOne(selection, 'a.png', NaN, true);
        expect(isSelected(selection, 'a.png', NaN)).toBe(true);
        setRange(selection, 0, 9, true);
        expect(selection.include.has('a.png')).toBe(true);
    });
});
