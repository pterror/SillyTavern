import { expect, test } from 'vite-plus/test';
import { requestFitsBudget } from '../protocol.ts';
import { gistOf } from './Cards.tsx';
import { pageLayout } from './layout.ts';
import { chanceOf, comesOf } from './EntrySettings.tsx';
import { NOTHING_TYPED, filterOf } from './Search.tsx';
import { paragraphsOf } from './Text.tsx';

test('renders text as paragraphs with linked names', () => {
    const text = 'Ilse keeps the Lantern House.\n\nThe Pale Choir sings.\nAt low water.';
    const links = [
        { entry: '2', from: 15, to: 28, picture: null },
        { entry: '1', from: 0, to: 4, picture: '/stored-images/a' },
        { entry: '3', from: 31, to: 45, picture: null },
    ];
    expect(paragraphsOf(text, links)).toEqual([
        [
            { text: 'Ilse', link: '1', picture: '/stored-images/a' },
            { text: ' keeps the ', link: null },
            { text: 'Lantern House', link: '2', picture: null },
            { text: '.', link: null },
        ],
        [
            { text: 'The Pale Choir', link: '3', picture: null },
            { text: ' sings.\nAt low water.', link: null },
        ],
    ]);
    expect(paragraphsOf('', [])).toEqual([]);
});

test('shows the first paragraph on a card unless it is just the name', () => {
    expect(gistOf({ label: { thing: '1', text: 'Ilse', labelKind: 'name' }, text: '\nFirst line.\nSecond.' })).toBe(
        'First line.',
    );
    expect(gistOf({ label: { thing: '1', text: 'Bells ring', labelKind: 'excerpt' }, text: 'Bells ring.' })).toBe('');
});

test('builds the prompt sentence from upstream fields', () => {
    expect(comesOf({ constant: false, vectorized: false, disable: false })).toBe('brought up');
    expect(comesOf({ constant: true, vectorized: false, disable: false })).toBe('always');
    expect(comesOf({ constant: true, vectorized: false, disable: true })).toBe('never');
    expect(comesOf({ constant: false, vectorized: true, disable: false })).toBe('found');
    expect(chanceOf({ probability: 50, useProbability: true })).toBe(50);
    expect(chanceOf({ probability: 50, useProbability: false })).toBe(100);
});

test('fits one full top-level entry within a request', () => {
    const wide = pageLayout(1280);
    expect(wide.columns).toBe(3);
    expect(wide.overview.regionsByNestingLevel).toEqual([
        { columns: 3, rows: 2 },
        { columns: 3, rows: 2 },
    ]);
    expect(pageLayout(390).columns).toBe(1);
    expect(pageLayout(390).overview.regionsByNestingLevel).toEqual([
        { columns: 1, rows: 4 },
        { columns: 1, rows: 4 },
    ]);
    for (const width of [390, 800, 1280, 4000]) {
        expect(requestFitsBudget(1, pageLayout(width).overview)).toBe(true);
    }
});

test('sends the search box text whole with its region', () => {
    expect(filterOf(NOTHING_TYPED)).toEqual({ query: '', chips: [] });
    const chip = { kind: '1', target: '7', depth: 'anyDepth' as const };
    expect(filterOf({ query: 'lan', scope: { chip, label: 'Saltmarrow' } })).toEqual({ query: 'lan', chips: [chip] });
});
