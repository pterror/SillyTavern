import { createSignal } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { Collection, placementOf } from '../src/collection.tsx';
import { Button, Dialog, Name } from '../src/index.ts';
import { Picker } from '../src/picker.tsx';
import { toElement } from '../src/host.ts';
import type { Placement } from '../src/api.ts';
import { deferred, mount, nameOf, press, type, view } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function mounted(...args: Parameters<typeof mount>) {
    const m = mount(...args);
    cleanups.push(m.dispose);
    return m;
}

const named = (name: string): Text => text`${name as Data}`;
const ids = (count: number) => Array.from({ length: count }, (_, at) => `t${at}`);
const optionTexts = (host: Element) => [...host.querySelectorAll('[role=option]')].map((option) => option.textContent);

test('placementOf names the moved item and its new neighbor', () => {
    expect(placementOf(['a', 'b', 'c'], ['a', 'b', 'c'])).toBe(null);
    expect(placementOf(['a', 'b', 'c'], ['b', 'a', 'c'])).toEqual({ id: 'b', placement: { before: 'a' } });
    expect(placementOf(['a', 'b', 'c'], ['a', 'c', 'b'])).toEqual({ id: 'c', placement: { before: 'b' } });
    expect(placementOf(['a', 'b', 'c'], ['b', 'c', 'a'])).toEqual({ id: 'a', placement: { after: 'c' } });
    expect(placementOf(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual({ id: 'c', placement: { before: 'a' } });
});

test('Collection draws a window of a thousand items, their looks and badges, and asks for more at the end', async () => {
    const more = vi.fn();
    const m = mounted(() => (
        <Collection
            label={text`Tags`}
            items={ids(1000)}
            item={(id) => ({ title: named(id), look: 'tag:x', badges: [text`New`], meta: text`${3}` })}
            onLoadMore={more}
        />
    ));
    const drawn = m.host.querySelectorAll('[role=option]').length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(100);
    expect(m.host.querySelector('[role=option] [data-thing="tag:x"]')?.textContent).toBe('t0');
    expect(optionTexts(m.host)[0]).toBe('t0New3');
    expect(more).not.toHaveBeenCalled();
    press(m.host.querySelector('[role=listbox]')!, 'End');
    await vi.waitFor(() => expect(more).toHaveBeenCalled());
});

test('Collection moves the active item by Alt+Arrow, shows the order while the move runs, and reverts a refusal', async () => {
    const [items, setItems] = createSignal(['a', 'b', 'c']);
    const moves: [string, Placement][] = [];
    let settle = deferred();
    const m = mounted(() => (
        <Collection
            label={text`Tags`}
            items={items()}
            item={(id) => ({ title: named(id) })}
            selected="a"
            onReorder={(id, placement) => {
                moves.push([id, placement]);
                return settle.promise;
            }}
        />
    ));
    const list = m.host.querySelector('[role=listbox]')!;
    press(list, 'Home');
    press(list, 'ArrowDown', { altKey: true });
    // A swap of neighbors is the same order either way: the one moved down, or the other up.
    await vi.waitFor(() => expect(moves).toHaveLength(1));
    expect([
        ['a', { after: 'b' }],
        ['b', { before: 'a' }],
    ]).toContainEqual(moves[0]);
    expect(optionTexts(m.host)).toEqual(['b', 'a', 'c']);
    settle.resolve();
    setItems(['b', 'a', 'c']);
    await vi.waitFor(() => expect(optionTexts(m.host)).toEqual(['b', 'a', 'c']));

    settle = deferred();
    press(list, 'ArrowDown', { altKey: true });
    await vi.waitFor(() => expect(moves).toHaveLength(2));
    settle.reject(new Error('no room'));
    await vi.waitFor(() => expect(optionTexts(m.host)).toEqual(['b', 'a', 'c']));
    await vi.waitFor(() => expect(m.host.querySelector('[role=alert]')).not.toBe(null));
});

test('Dialog is a named modal; what it focuses as it opens takes keys; Escape closes it through onClose', async () => {
    const closed = vi.fn();
    const pressed = vi.fn();
    const m = mounted(() =>
        toElement(
            view(Dialog, {
                title: text`Delete tag`,
                onClose: closed,
                actions: view(Button, { label: text`Delete`, tone: 'danger', onPress: pressed }),
                children: view(Name, { name: 'Fantasy' as Data, thing: 'tag:1' }),
            }),
        ),
    );
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    const dialog = document.querySelector('[role=dialog]')!;
    expect(nameOf(dialog)).toBe('Delete tag');
    expect(dialog.querySelector('[data-thing="tag:1"]')?.textContent).toBe('Fantasy');
    expect(dialog.querySelector('button')?.textContent).toContain('Delete');
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog.querySelector('button')));
    press(dialog.querySelector('button')!, 'Enter');
    await vi.waitFor(() => expect(pressed).toHaveBeenCalled());
    press(dialog, 'Escape');
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    m.dispose();
});

test('a Dialog drawn in another one stacks: shown and named, the one below inert, and a press or Escape in it is not the lower one’s', async () => {
    const [asking, setAsking] = createSignal(false);
    const outerClosed = vi.fn();
    const answered = vi.fn();
    const m = mounted(() =>
        toElement(
            view(Dialog, {
                title: text`Swipes`,
                onClose: outerClosed,
                actions: view(Button, { label: text`Delete`, onPress: () => void setAsking(true) }),
                get children() {
                    return asking()
                        ? view(Dialog, {
                              title: text`Delete swipe`,
                              onClose: () => void setAsking(false),
                              actions: view(Button, { label: text`Yes`, onPress: answered }),
                          })
                        : null;
                },
            }),
        ),
    );
    await vi.waitFor(() => expect(document.querySelector('[role=dialog]')).not.toBe(null));
    const outer = document.querySelector('[role=dialog]')!;
    const remove = outer.querySelector('button')!;
    setAsking(true);
    const shown = () => [...document.querySelectorAll('[role=dialog]')].filter((one) => one.matches(':popover-open'));
    await vi.waitFor(() => expect(shown()).toHaveLength(2));
    const inner = [...document.querySelectorAll('[role=dialog]')].find((one) => nameOf(one) === 'Delete swipe')!;
    expect(remove.closest('[inert]')).not.toBe(null);
    expect(inner.closest('[inert]')).toBe(null);
    const yes = [...inner.querySelectorAll('button')].find((button) => button.textContent.includes('Yes'))!;
    await vi.waitFor(() => expect(document.activeElement).toBe(yes));
    yes.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerId: 1 }));
    press(yes, 'Enter');
    await vi.waitFor(() => expect(answered).toHaveBeenCalled());
    press(yes, 'Escape');
    await vi.waitFor(() => expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1));
    expect(outerClosed).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(remove.closest('[inert]')).toBe(null));
    m.dispose();
});

test('a searched Picker asks for each query and shows the latest answer, choices kept as chips', async () => {
    const asked: string[] = [];
    const [value, setValue] = createSignal<readonly string[]>([]);
    const typed: string[] = [];
    const m = mounted(() => (
        <Picker
            label={text`Tags`}
            multiple
            options={{
                search: async (query) => {
                    asked.push(query);
                    return ids(5)
                        .filter((id) => id.includes(query))
                        .map((id) => ({ id, label: named(id), look: `tag:${id}` }));
                },
            }}
            value={value()}
            onChange={(next) => {
                setValue(next);
            }}
            onTyped={(name) => {
                typed.push(name);
            }}
        />
    ));
    const field = m.host.querySelector('[role=combobox]')!;
    type(field, 't3');
    await vi.waitFor(() => expect(asked).toContain('t3'));
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(optionTexts(m.host)[0]).toBe('t3'));
    press(field, 'Enter');
    await vi.waitFor(() => expect(value()).toEqual(['t3']));
    await vi.waitFor(() =>
        expect(m.host.querySelector('[data-part=chip] [data-thing="tag:t3"]')?.textContent).toBe('t3'),
    );
    type(field, 'Brand new');
    await vi.waitFor(() => expect(asked).toContain('Brand new'));
    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(optionTexts(m.host).at(-1)).toBe('Use “Brand new”'));
    press(field, 'End');
    press(field, 'Enter');
    await vi.waitFor(() => expect(typed).toEqual(['Brand new']));
});

test('Collection lists items under their groups’ headings, each a group named by its heading', () => {
    const groupOf: Record<string, Text> = { a: text`Fruit`, b: text`Fruit`, c: text`Roots` };
    const m = mounted(() => (
        <Collection
            label={text`Food`}
            items={['a', 'b', 'c']}
            item={(id) => ({ title: named(id), group: groupOf[id] })}
        />
    ));
    const groups = [...m.host.querySelectorAll('[role=group]')];
    expect(groups.map((group) => [nameOf(group), optionTexts(group)])).toEqual([
        ['Fruit', ['a', 'b']],
        ['Roots', ['c']],
    ]);
});

test('Picker lists options under their groups’ headings', () => {
    const m = mounted(() => (
        <Picker
            label={text`Start from`}
            options={[
                { id: 'mine', label: named('Mine'), group: text`Your presets` },
                { id: 'llama', label: named('Llama'), group: text`Built-in` },
            ]}
            value={null}
            onChange={() => {}}
        />
    ));
    press(m.host.querySelector('[role=combobox]')!, 'ArrowDown');
    const groups = [...document.querySelectorAll('[role=group]')];
    expect(groups.map((group) => [nameOf(group), optionTexts(group)])).toEqual([
        ['Your presets', ['Mine']],
        ['Built-in', ['Llama']],
    ]);
});
