import { expect, test } from 'vite-plus/test';
import { feedLayout } from '../src/feed-layout.ts';

const articles = (...items: string[]) => ({ items: items.map((item) => ({ item, label: '' })) });
const UNMEASURED = { estimate: 100 };

test('an article keeps its measured height as others are added and removed above it', () => {
    const { pages, layout } = feedLayout();
    pages(articles('b', 'c'), null);
    const rows = layout.measure(layout.measure(UNMEASURED, 'b', 0, 30), 'c', 1, 50);
    expect(layout.extent(rows, 2).height).toBe(80);

    pages(articles('a', 'b', 'c'), null);
    expect([0, 1, 2].map((rank) => layout.place(rows, rank).y)).toEqual([0, 100, 130]);
    expect(layout.extent(rows, 3).height).toBe(180);

    pages(articles('c'), null);
    expect(layout.extent(rows, 1).height).toBe(50);
});

test('the articles in some pixels are those whose measured places reach into them', () => {
    const { pages, layout } = feedLayout();
    pages(articles('a', 'b', 'c', 'd'), null);
    const rows = layout.measure(UNMEASURED, 'a', 0, 300);
    expect(layout.ranksIn(rows, 0, 300, 4)).toEqual({ from: 0, to: 1 });
    expect(layout.ranksIn(rows, 299, 301, 4)).toEqual({ from: 0, to: 2 });
    expect(layout.ranksIn(rows, 450, 5000, 4)).toEqual({ from: 2, to: 4 });
    expect(layout.ranksIn(rows, 0, 300, 0)).toEqual({ from: 0, to: 0 });
});

test('a height measured again gives new layout data only when it changed', () => {
    const { pages, layout } = feedLayout();
    pages(articles('a'), null);
    const rows = layout.measure(UNMEASURED, 'a', 0, 30);
    expect(layout.measure(rows, 'a', 0, 30)).toBe(rows);
    expect(layout.measure(rows, 'a', 0, 31)).not.toBe(rows);
});
