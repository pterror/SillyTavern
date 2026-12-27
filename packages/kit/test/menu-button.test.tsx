import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { MenuButton } from '../src/menu-button.tsx';
import { ReachProvider } from '../src/reach.ts';
import { mount, nameOf, press, reach } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const itemsOf = (host: Element) => [...host.querySelectorAll('[role=menuitem]')];

test('MenuButton opens by keyboard on its first item, runs the chosen action or command, and gives focus back', async () => {
    const renamed = vi.fn();
    const run = vi.fn();
    const m = mount(
        () => (
            <MenuButton
                label={text`Actions`}
                icon="more"
                iconOnly
                items={[
                    { label: text`Rename`, onPress: renamed },
                    { label: text`Archive`, disabled: true, onPress: () => undefined },
                    { command: 'chat.new' },
                ]}
            />
        ),
        { 'chat.new': { label: text`New chat`, icon: 'add', run } },
    );
    cleanups.push(m.dispose);
    const button = m.host.querySelector('button')!;
    expect(nameOf(button)).toBe('Actions');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    // Out of reach, a closed menu holds nothing.
    expect(itemsOf(m.host)).toEqual([]);
    await reach(button);
    press(button, 'Enter');
    await vi.waitFor(() => expect(button.getAttribute('aria-expanded')).toBe('true'));
    expect(itemsOf(m.host).map(nameOf)).toEqual(['Rename', 'Archive', 'New chat']);
    expect(itemsOf(m.host)[1]!.getAttribute('aria-disabled')).toBe('true');
    expect(itemsOf(m.host)[2]!.querySelector('kbd')?.textContent).toBe('Ctrl+K');
    await vi.waitFor(() => expect(document.activeElement).toBe(itemsOf(m.host)[0]));
    press(document.activeElement!, 'Enter');
    await vi.waitFor(() => expect(renamed).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
    press(button, 'ArrowUp');
    await vi.waitFor(() => expect(document.activeElement).toBe(itemsOf(m.host)[2]));
    press(document.activeElement!, 'Enter');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
});

test('a MenuButton whose chosen action is refused shows why at the button', async () => {
    const m = mount(() => (
        <MenuButton
            label={text`Actions`}
            items={[{ label: text`Delete`, onPress: () => Promise.reject(text`It is in use.`) }]}
        />
    ));
    cleanups.push(m.dispose);
    const button = m.host.querySelector('button')!;
    expect(nameOf(button)).toBe('Actions');
    await reach(button);
    press(button, 'ArrowDown');
    await vi.waitFor(() => expect(document.activeElement).toBe(itemsOf(m.host)[0]));
    // Red by its word: no tone was given.
    expect(itemsOf(m.host)[0]!.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('danger');
    press(document.activeElement!, 'Enter');
    await vi.waitFor(() => expect(m.host.querySelector('[data-part=note]')?.textContent).toBe('It is in use.'));
});

test("a MenuButton out of its list's reach becomes the widget as it is pressed, and opens", async () => {
    const renamed = vi.fn();
    const draw = () => (
        <ReachProvider value={() => false}>
            <MenuButton
                label={text`Actions`}
                items={[
                    { label: text`Rename`, onPress: renamed },
                    { label: text`Archive`, onPress: () => undefined },
                ]}
            />
        </ReachProvider>
    );
    const trigger = (host: Element) => host.querySelector<HTMLElement>('[data-part=trigger]')!;

    const clicked = mount(draw);
    cleanups.push(clicked.dispose);
    expect(nameOf(trigger(clicked.host))).toBe('Actions');
    expect(trigger(clicked.host).id).toBe('');
    trigger(clicked.host).click();
    await vi.waitFor(() => expect(trigger(clicked.host).getAttribute('aria-expanded')).toBe('true'));
    expect(itemsOf(clicked.host).map(nameOf)).toEqual(['Rename', 'Archive']);
    for (const type of ['pointerdown', 'pointerup'])
        itemsOf(clicked.host)[0]!.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1 }));
    await vi.waitFor(() => expect(renamed).toHaveBeenCalledTimes(1));

    const keyed = mount(draw);
    cleanups.push(keyed.dispose);
    press(trigger(keyed.host), 'ArrowUp');
    await vi.waitFor(() => expect(document.activeElement).toBe(itemsOf(keyed.host)[1]));
    // Closed and left, it is drawn without the widget again.
    press(document.activeElement!, 'Escape');
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger(keyed.host)));
    trigger(keyed.host).blur();
    await vi.waitFor(() => expect(trigger(keyed.host).id).toBe(''));
});

test("an item of an icon-only MenuButton's menu doesn't show the button's name", async () => {
    const m = mount(() => (
        <MenuButton
            label={text`Actions`}
            icon="more"
            iconOnly
            items={[{ label: text`Rename`, onPress: () => undefined }]}
        />
    ));
    cleanups.push(m.dispose);
    const button = m.host.querySelector('button')!;
    await reach(button);
    press(button, 'Enter');
    await vi.waitFor(() => expect(itemsOf(m.host)).toHaveLength(1));
    // Shown while the menu itself is being shown, the name's popover is refused by the browser.
    const shown = vi.spyOn(HTMLElement.prototype, 'showPopover');
    itemsOf(m.host)[0]!.dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(shown).not.toHaveBeenCalled();
    shown.mockRestore();
});
