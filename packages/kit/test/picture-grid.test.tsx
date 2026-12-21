import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createSignal } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { MenuAction, Where } from '../src/api.ts';
import { PictureGrid } from '../src/picture-grid.tsx';
import { mount, nameOf, press } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const PICTURES: Record<string, { title: string; picture: string | null; video?: boolean }> = {
    dawn: { title: 'Dawn', picture: '/bg/dawn.png' },
    dusk: { title: 'Dusk', picture: '/bg/dusk.mp4', video: true },
    none: { title: 'Nothing', picture: null },
};

function grid(
    onOpen: (id: string, where: Where) => PromiseLike<unknown> | void,
    renamed = vi.fn(),
    bulk?: (picked: readonly string[]) => readonly MenuAction[],
) {
    const [selected, setSelected] = createSignal<string | null>('dawn');
    const m = mount(() => (
        <PictureGrid
            label={text`Backgrounds`}
            items={Object.keys(PICTURES)}
            item={(id) => ({ ...PICTURES[id]!, title: text`${PICTURES[id]!.title as Data}` })}
            current={selected()}
            header={text`Folder: All`}
            bulk={bulk}
            onOpen={(id, where) => {
                const until = onOpen(id, where);
                void Promise.resolve(until).then(
                    () => setSelected(id),
                    () => undefined,
                );
                return until;
            }}
            actions={(id) => [
                { label: text`Rename`, onPress: () => renamed(id) },
                { label: text`Delete`, tone: 'danger', onPress: () => undefined },
            ]}
        />
    ));
    cleanups.push(m.dispose);
    const root = m.host.querySelector<HTMLElement>('[role=grid]')!;
    const cells = () => [...m.host.querySelectorAll<HTMLElement>('[role=gridcell]')];
    return { ...m, root, cells, selected };
}

test('PictureGrid draws each item as a picture cell named by its title, then its actions cell', () => {
    const { root, cells } = grid(() => undefined);
    expect(nameOf(root)).toBe('Backgrounds');
    expect(cells().map(nameOf)).toEqual(['Dawn', 'More', 'Dusk', 'More', 'Nothing', 'More']);
    expect(cells()[0]!.getAttribute('aria-current')).toBe('true');
    expect(root.getAttribute('aria-multiselectable')).not.toBe('true');
    expect(cells()[0]!.querySelector('img')?.getAttribute('src')).toBe('/bg/dawn.png');
    expect(cells()[2]!.querySelector('video')?.getAttribute('src')).toBe('/bg/dusk.mp4');
    expect(cells()[4]!.querySelector('[data-part=no-picture]')).not.toBeNull();
    expect(cells()[1]!.getAttribute('aria-haspopup')).toBe('menu');
});

test('PictureGrid draws no actions cell for an item with no actions', () => {
    const m = mount(() => (
        <PictureGrid
            label={text`Backgrounds`}
            items={['dawn', 'none']}
            item={(id) => ({ ...PICTURES[id]!, title: text`${PICTURES[id]!.title as Data}` })}
            actions={(id) => (id === 'none' ? [] : [{ label: text`Rename`, onPress: () => undefined }])}
        />
    ));
    cleanups.push(m.dispose);
    expect([...m.host.querySelectorAll('[role=gridcell]')].map(nameOf)).toEqual(['Dawn', 'More', 'Nothing']);
});

test('Enter on an item opens it through onOpen, and a refusal shows at the grid and keeps the current item', async () => {
    const chosen = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
    const { root, cells, host, selected } = grid(chosen);
    root.focus();
    press(root, 'ArrowDown');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells()[2]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(chosen).toHaveBeenCalledWith('dusk', 'here'));
    await vi.waitFor(() => expect(selected()).toBe('dusk'));
    await vi.waitFor(() => expect(cells()[2]!.getAttribute('aria-current')).toBe('true'));

    chosen.mockImplementationOnce(() => Promise.reject(text`It is gone.`));
    press(root, 'ArrowDown');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells()[4]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toBe('It is gone.'));
    expect(selected()).toBe('dusk');
    await vi.waitFor(() => expect(cells()[2]!.getAttribute('aria-current')).toBe('true'));
});

test('an item’s actions cell opens its menu, and a chosen item runs and closes it', async () => {
    const renamed = vi.fn();
    const { root, cells, host } = grid(() => undefined, renamed);
    root.focus();
    press(root, 'ArrowRight');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells()[1]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(cells()[1]!.getAttribute('aria-expanded')).toBe('true'));
    const items = [...host.querySelectorAll<HTMLElement>('[role=menu] [role=menuitem]')];
    expect(items.map(nameOf)).toEqual(['Rename', 'Delete']);
    press(items[0]!, 'Enter');
    await vi.waitFor(() => expect(renamed).toHaveBeenCalledWith('dawn'));
    await vi.waitFor(() => expect(cells()[1]!.getAttribute('aria-expanded')).not.toBe('true'));
});

// The item cells, without their actions cells.
const itemCells = (cells: HTMLElement[]) => cells.filter((cell) => cell.hasAttribute('data-item'));
const pickedOf = (cells: HTMLElement[]) =>
    itemCells(cells)
        .filter((cell) => cell.getAttribute('aria-selected') === 'true')
        .map((cell) => cell.dataset['item']);

test('Enter opens an item while nothing is picked; Space starts picking and goes on picking or unpicking', async () => {
    const opened = vi.fn();
    const { root, cells } = grid(opened, vi.fn(), () => []);
    expect(root.getAttribute('aria-multiselectable')).toBe('true');
    root.focus();
    press(root, 'Home');
    press(root, 'Enter');
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('dawn', 'here'));
    press(root, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn']));
    press(root, 'ArrowRight');
    press(root, 'ArrowRight');
    press(root, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn', 'dusk']));
    press(root, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn']));
    expect(opened).not.toHaveBeenCalledWith('dusk', 'here');
});

test('the bulk bar replaces the header while any is picked, runs an action on the picks and clears them', async () => {
    const moved = vi.fn<(picked: readonly string[]) => Promise<void>>(() => Promise.resolve());
    const { root, cells, host } = grid(vi.fn(), vi.fn(), (picked) => [
        { label: text`Add to folder`, onPress: () => moved(picked) },
    ]);
    expect(host.textContent).toContain('Folder: All');
    root.focus();
    press(root, 'a', { ctrlKey: true });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn', 'dusk', 'none']));
    expect(host.textContent).not.toContain('Folder: All');
    expect(host.querySelector('[data-part=count]')?.textContent).toBe('3 selected');
    const add = [...host.querySelectorAll('button')].find((button) => nameOf(button) === 'Add to folder')!;
    press(add, 'Enter');
    await vi.waitFor(() => expect(moved).toHaveBeenCalledWith(['dawn', 'dusk', 'none']));
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual([]));
    expect(host.textContent).toContain('Folder: All');
});

test('Shift with the arrows picks the run to where it lands, and Escape clears the picks', async () => {
    const { root, cells, host } = grid(vi.fn(), vi.fn(), () => []);
    root.focus();
    press(root, 'Home');
    press(root, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn']));
    press(root, 'ArrowDown', { shiftKey: true });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn', 'dusk']));
    press(root, 'ArrowDown', { shiftKey: true });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn', 'dusk', 'none']));
    press(root, 'Escape');
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual([]));
    expect(host.querySelector('[data-part=bulk]')).toBeNull();
});

const tap = (target: Element, init: PointerEventInit = {}) => {
    for (const type of ['pointerdown', 'pointerup'])
        target.dispatchEvent(
            new PointerEvent(type, { bubbles: true, composed: true, button: 0, pointerId: 1, ...init }),
        );
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, button: 0, ...init }));
};

test('a press opens an item while nothing is picked; its corner tick picks it, and then a press picks or unpicks', async () => {
    const opened = vi.fn();
    const { cells } = grid(opened, vi.fn(), () => []);
    const [dawn, dusk] = itemCells(cells());
    tap(dawn!);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('dawn', 'here'));
    tap(dusk!.querySelector('[data-part=tick]')!);
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dusk']));
    tap(itemCells(cells())[0]!);
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn', 'dusk']));
    tap(itemCells(cells())[1]!);
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dawn']));
    expect(opened).toHaveBeenCalledTimes(1);
});

test('a middle click opens an item in a new tab; Ctrl or Shift with a press does too where nothing can be picked', async () => {
    const opened = vi.fn();
    const { cells } = grid(opened);
    const [dawn, dusk] = itemCells(cells());
    dawn!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    tap(dusk!, { ctrlKey: true });
    tap(dawn!, { shiftKey: true });
    await vi.waitFor(() =>
        expect(opened.mock.calls).toEqual([
            ['dawn', 'newTab'],
            ['dusk', 'newTab'],
            ['dawn', 'newTab'],
        ]),
    );
});

test('with bulk, Ctrl with a press picks and opens nothing; a middle click still opens', async () => {
    const opened = vi.fn();
    const { cells } = grid(opened, vi.fn(), () => []);
    const [dawn, dusk] = itemCells(cells());
    tap(dusk!, { ctrlKey: true });
    await vi.waitFor(() => expect(pickedOf(cells())).toEqual(['dusk']));
    dawn!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    await vi.waitFor(() => expect(opened.mock.calls).toEqual([['dawn', 'newTab']]));
});
