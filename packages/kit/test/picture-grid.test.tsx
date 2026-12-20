import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createSignal } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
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

function grid(onSelect: (id: string) => PromiseLike<unknown> | void, renamed = vi.fn()) {
    const [selected, setSelected] = createSignal<string | null>('dawn');
    const m = mount(() => (
        <PictureGrid
            label={text`Backgrounds`}
            items={Object.keys(PICTURES)}
            item={(id) => ({ ...PICTURES[id]!, title: text`${PICTURES[id]!.title as Data}` })}
            selected={selected()}
            onSelect={(id) => {
                const until = onSelect(id);
                void Promise.resolve(until).then(
                    () => setSelected(id),
                    () => undefined,
                );
                return until;
            }}
            actions={(id) => [{ label: text`Rename`, onPress: () => renamed(id) }]}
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
    expect(cells()[0]!.getAttribute('aria-selected')).toBe('true');
    expect(cells()[0]!.querySelector('img')?.getAttribute('src')).toBe('/bg/dawn.png');
    expect(cells()[2]!.querySelector('video')?.getAttribute('src')).toBe('/bg/dusk.mp4');
    expect(cells()[4]!.querySelector('[data-part=no-picture]')).not.toBeNull();
    expect(cells()[1]!.getAttribute('aria-haspopup')).toBe('menu');
});

test('Enter on an item selects it through onSelect, and a refusal shows at the grid and keeps the selection', async () => {
    const chosen = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());
    const { root, cells, host, selected } = grid(chosen);
    root.focus();
    press(root, 'ArrowDown');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells()[2]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(chosen).toHaveBeenCalledWith('dusk'));
    await vi.waitFor(() => expect(selected()).toBe('dusk'));
    await vi.waitFor(() => expect(cells()[2]!.getAttribute('aria-selected')).toBe('true'));

    chosen.mockImplementationOnce(() => Promise.reject(text`It is gone.`));
    press(root, 'ArrowDown');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells()[4]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(host.querySelector('[role=alert]')?.textContent).toBe('It is gone.'));
    expect(selected()).toBe('dusk');
    await vi.waitFor(() => expect(cells()[2]!.getAttribute('aria-selected')).toBe('true'));
});

test('an item’s actions open in a popover at its actions cell, and a chosen one runs and closes it', async () => {
    const renamed = vi.fn();
    const { root, cells, host } = grid(() => undefined, renamed);
    root.focus();
    press(root, 'ArrowRight');
    await vi.waitFor(() => expect(root.getAttribute('aria-activedescendant')).toBe(cells()[1]!.id));
    press(root, 'Enter');
    await vi.waitFor(() => expect(cells()[1]!.getAttribute('aria-expanded')).toBe('true'));
    const popover = host.querySelector<HTMLElement>('[data-kit=popover]')!;
    expect(nameOf(popover)).toBe('Dawn');
    const rename = [...popover.querySelectorAll('button')].find((button) => nameOf(button) === 'Rename')!;
    press(rename, 'Enter');
    await vi.waitFor(() => expect(renamed).toHaveBeenCalledWith('dawn'));
    await vi.waitFor(() => expect(host.querySelector('[data-kit=popover]')).toBeNull());
    expect(cells()[1]!.getAttribute('aria-expanded')).toBe('false');
});
