import { expect, test } from 'vite-plus/test';
import { pathAround } from '../src/layers/cut-behind.ts';

const view = { top: 0, right: 100, bottom: 100, left: 0 };

/** Whether what is at a point of the element shows, by the even-odd rule. */
function shows(path: string, x: number, y: number): boolean {
    const points = path
        .slice('polygon(evenodd, '.length, -1)
        .split(', ')
        .map((point) => point.split(' ').map(parseFloat) as [number, number]);
    let isIn = false;
    for (const [at, [toX, toY]] of points.entries()) {
        const [fromX, fromY] = points.at(at - 1)!;
        if (fromY > y !== toY > y && x < ((toX - fromX) * (y - fromY)) / (toY - fromY) + fromX) isIn = !isIn;
    }
    return isIn;
}

test('nothing shows where holes are, also where two overlap, and everything else does', () => {
    const holes = [
        { top: 10, right: 50, bottom: 50, left: 10 },
        { top: 30, right: 80, bottom: 70, left: 30 },
    ];
    const path = pathAround(holes, view, view);
    for (const [x, y] of [
        [20, 20],
        [40, 40],
        [70, 60],
    ])
        expect(shows(path, x!, y!)).toBe(false);
    for (const [x, y] of [
        [5, 5],
        [20, 60],
        [70, 20],
        [90, 90],
    ])
        expect(shows(path, x!, y!)).toBe(true);
});

test('a hole is as round as its box, and placed from the corner of the element', () => {
    const round = [10, 10] as const;
    const hole = { top: 20, right: 60, bottom: 60, left: 20, radii: [round, round, round, round] };
    const path = pathAround([hole], { left: 5, top: 0 }, view);
    expect(shows(path, 16, 21)).toBe(true);
    expect(shows(path, 20, 25)).toBe(false);
    expect(shows(path, 35, 21)).toBe(false);
});
