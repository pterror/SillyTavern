import { expect, test } from 'vite-plus/test';
import { countSelected, changed, isSelected, NOTHING_SELECTED } from './protocol.ts';
import type { Change, ListState } from './protocol.ts';

const state = { selection: { ...NOTHING_SELECTED, selecting: true } } as ListState;
const click = (position: number, selected: boolean, range = false): Change => ({
    what: 'select',
    character: String(position),
    position,
    range,
    selected,
});
const selectedOf = ({ selection }: ListState) =>
    Array.from({ length: 10 }, (_, at) => at).filter((at) => isSelected(selection, String(at), at));

test('a click on a row counts once, also when it is done again on a state that has it', () => {
    const clicks = [click(1, true), click(5, true, true), click(3, false), click(8, true)];
    let now = state;
    for (const each of clicks) {
        const next = changed(now, each);
        expect(changed(next, each)).toEqual(next);
        now = next;
    }
    expect(selectedOf(now)).toEqual([1, 2, 4, 5, 8]);
    expect(countSelected(now.selection, 10).count).toBe(5);
});

test('with everything selected, a click leaves one out', () => {
    const all = changed(state, { what: 'selectAll', selected: true });
    const now = changed(all, click(4, false));
    expect(changed(now, click(4, false))).toEqual(now);
    expect(selectedOf(now)).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9]);
    expect(selectedOf(changed(now, click(4, true)))).toHaveLength(10);
});
