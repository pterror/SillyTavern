import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createSignal, flush } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { DateTime } from '../src/facts.tsx';
import { TreeGrid } from '../src/tree-grid.tsx';
import type { Where } from '../src/api.ts';
import { mount, nameOf, press } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const TITLES: Record<string, string> = { a: 'Alpha', b: 'Beta', b1: 'Beta, other ending', c: 'Gamma' };

function grid() {
    const [expanded, setExpanded] = createSignal<readonly string[]>([]);
    const opened: [string, Where][] = [];
    const renamed = vi.fn();
    const more = vi.fn();
    const m = mount(() => (
        <TreeGrid
            label={text`History`}
            rows={['a', 'b', 'c']}
            row={(id) => ({
                title: text`${TITLES[id]! as Data}`,
                text: text`Text of ${id as Data}`,
                current: id === 'a',
                children: id === 'b' ? (expanded().includes('b') ? ['b1'] : []) : undefined,
            })}
            expanded={expanded()}
            onExpand={(id, open) => {
                setExpanded(open ? [...expanded(), id] : expanded().filter((each) => each !== id));
            }}
            onOpen={(id, where) => {
                opened.push([id, where]);
            }}
            actions={(id) => [{ label: text`Rename`, onPress: () => renamed(id) }]}
            onLoadMore={more}
        />
    ));
    cleanups.push(m.dispose);
    const root = m.host.querySelector<HTMLElement>('[role=treegrid]')!;
    const rows = () => [...m.host.querySelectorAll<HTMLElement>('[role=row]')];
    const cells = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>('[role=gridcell]')];
    return { ...m, root, rows, cells, opened, renamed, more, expanded };
}

test('TreeGrid draws each row as a cell drawing it and an actions cell, and asks for more at the end', async () => {
    const { root, rows, cells, more } = grid();
    expect(nameOf(root)).toBe('History');
    expect(rows().map((row) => cells(row)[0]!.textContent)).toEqual([
        'AlphaText of a',
        'BetaText of b',
        'GammaText of c',
    ]);
    expect(rows()[0]!.querySelector('[aria-current=true]')).not.toBeNull();
    expect(rows()[1]!.getAttribute('aria-expanded')).toBe('false');
    expect(cells(rows()[0]!)[1]!.textContent).toBe('More');
    await vi.waitFor(() => expect(more).toHaveBeenCalled());
});

test('TreeGrid opens a row by Enter on it, a branch too, and by a press, in a new tab with Ctrl', () => {
    const { root, rows, opened, expanded } = grid();
    press(root, 'ArrowDown');
    press(root, 'Enter');
    rows()[0]!
        .querySelector<HTMLElement>('[data-tree-cell=item]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    flush();
    expect(opened).toEqual([
        ['b', 'here'],
        ['a', 'newTab'],
    ]);
    expect(expanded()).toEqual([]);
});

test('TreeGrid expands a branch by Right, showing its children, and opens a row’s menu from its actions cell by a press or Enter', async () => {
    const { root, rows, cells, renamed, host } = grid();
    press(root, 'ArrowDown');
    press(root, 'ArrowRight');
    await vi.waitFor(() =>
        expect(rows().map((row) => cells(row)[0]!.querySelector('[data-part=title]')!.textContent)).toEqual([
            'Alpha',
            'Beta',
            'Beta, other ending',
            'Gamma',
        ]),
    );
    expect(rows()[1]!.getAttribute('aria-expanded')).toBe('true');
    const actions = cells(rows()[0]!)[1]!;
    expect(actions.getAttribute('aria-haspopup')).toBe('menu');
    // interact hears a press as the pointer's, not as a click.
    const pointer = { bubbles: true, pointerId: 1, button: 0, isPrimary: true, pointerType: 'mouse' };
    actions.dispatchEvent(new PointerEvent('pointerdown', pointer));
    actions.dispatchEvent(new PointerEvent('pointerup', pointer));
    flush();
    const rename = await vi.waitFor(() => {
        const found = [...host.querySelectorAll<HTMLElement>('[role=menuitem]')].find(
            (item) => nameOf(item) === 'Rename',
        );
        if (found === undefined) throw new Error('no Rename');
        return found;
    });
    expect(actions.getAttribute('aria-expanded')).toBe('true');
    press(rename, 'Enter');
    await vi.waitFor(() => expect(renamed).toHaveBeenCalledWith('a'));
    await vi.waitFor(() => expect(actions.getAttribute('aria-expanded')).not.toBe('true'));
    press(root, 'ArrowUp');
    press(root, 'ArrowRight');
    press(root, 'ArrowRight');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells(rows()[0]!)[1]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(cells(rows()[0]!)[1]!.getAttribute('aria-expanded')).toBe('true'));
    expect([...host.querySelectorAll('[role=menuitem]')].map(nameOf)).toEqual(['Rename']);
});

test('DateTime words a date in the root’s date format, else the locale’s', () => {
    const at = Date.UTC(2026, 0, 2, 3, 4);
    const formatted = mount(() => <DateTime at={at} />, {}, { date: (when) => `on ${String(when)}` });
    cleanups.push(formatted.dispose);
    const time = formatted.host.querySelector('time')!;
    expect(time.textContent).toBe(`on ${at}`);
    expect(time.getAttribute('datetime')).toBe('2026-01-02T03:04:00.000Z');
    const plain = mount(() => <DateTime at="2026-01-02T03:04:00.000Z" />);
    cleanups.push(plain.dispose);
    expect(plain.host.querySelector('time')!.textContent).toContain('2026');
});
