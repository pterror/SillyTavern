import { afterEach, expect, test, vi } from 'vite-plus/test';
import { commandSurfaces } from '../src/command-surfaces.ts';
import { createCommands } from '../src/commands.ts';
import type { Command } from '../src/commands.ts';
import { createFocusActions } from '../src/focus-actions.ts';

const stops: (() => void)[] = [];
afterEach(() => {
    for (const stop of stops.splice(0).reverse()) stop();
    vi.useRealTimers();
    document.body.replaceChildren();
});

function setup() {
    const commands = createCommands();
    const surfaces = commandSurfaces({
        commands,
        focusActions: createFocusActions(commands, (text) => text),
        t: (text) => text,
    });
    stops.push(() => surfaces.stop());
    return { commands, surfaces };
}

const remove: Command = {
    id: 'remove',
    label: 'Remove',
    category: 'Test',
    className: 'command-danger',
    run: () => undefined,
};

test('sets menu row classes from command metadata', () => {
    const { surfaces } = setup();
    surfaces.openMenu(document.body, [{ ...remove, when: () => false }]);
    expect(document.querySelector('[role="menuitem"].command-danger')?.getAttribute('aria-disabled')).toBe('true');
    surfaces.openMenu(document.body, [{ ...remove, className: 'custom-style' }]);
    expect(document.querySelector('[role="menuitem"].custom-style')).not.toBeNull();
    expect(document.querySelector('[role="menuitem"].command-danger')).toBeNull();
});

test('sets palette row classes from command metadata', () => {
    const { commands, surfaces } = setup();
    stops.push(commands.register([remove]));
    surfaces.palette.set(true);
    expect(document.querySelector('[role="option"].command-danger')?.textContent).toContain('Remove');
});

test('highlights a menu row on hover without delay', () => {
    vi.useFakeTimers();
    const { surfaces } = setup();
    surfaces.openMenu(document.body, [{ ...remove, id: 'first' }, remove]);
    const rows = document.querySelectorAll('[role="menuitem"]');
    rows[1]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    vi.advanceTimersByTime(1);
    expect(rows[1]!.hasAttribute('data-active')).toBe(true);
    expect(rows[0]!.hasAttribute('data-active')).toBe(false);
});

test('shows shortcuts while the modifier is held for 250 ms', () => {
    vi.useFakeTimers();
    setup();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }));
    vi.advanceTimersByTime(249);
    expect(document.querySelector('.commandCheatsheet')?.matches(':popover-open')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(document.querySelector('.commandCheatsheet')?.matches(':popover-open')).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }));
    expect(document.querySelector('.commandCheatsheet')?.matches(':popover-open')).toBe(false);
});

test('evaluates availability once per shortcuts opening', () => {
    vi.useFakeTimers();
    const { commands } = setup();
    let enabled = true;
    const when = vi.fn(() => enabled);
    stops.push(
        commands.register(
            Array.from({ length: 100 }, (_, index) => ({
                id: `shortcut-${index}`,
                label: `Shortcut ${index}`,
                category: 'Test',
                keys: ['Control+k'],
                run: () => undefined,
                when,
            })),
        ),
    );
    const open = () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }));
        vi.advanceTimersByTime(250);
    };
    const rows = () =>
        [...document.querySelectorAll('.commandCheatsheet [role="group"] > div')].filter((row) =>
            row.textContent.startsWith('Shortcut '),
        );
    when.mockClear();
    open();
    expect(when).toHaveBeenCalledTimes(100);
    expect(rows()).toHaveLength(100);
    expect(rows().every((row) => !row.hasAttribute('aria-disabled'))).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control', bubbles: true }));
    enabled = false;
    when.mockClear();
    open();
    expect(when).toHaveBeenCalledTimes(100);
    expect(rows().every((row) => row.getAttribute('aria-disabled') === 'true')).toBe(true);
});

test('the palette lists what was found once something is typed, as it is at each opening', () => {
    const commands = createCommands();
    let ran = 0;
    let found = [{ id: 'setting:a', label: 'Chat: Send with Enter', category: 'Chat', run: () => void (ran += 1) }];
    const surfaces = commandSurfaces({
        commands,
        focusActions: createFocusActions(commands, (text) => text),
        t: (text) => text,
        found: () => found,
    });
    stops.push(() => surfaces.stop());
    stops.push(commands.register([remove]));
    const rows = () => [...document.querySelectorAll('[role="option"]')].map((row) => row.textContent);
    const typeIn = (typed: string) => {
        const field = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
        field.value = typed;
        field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    };
    surfaces.palette.set(true);
    expect(rows()).not.toContain('Chat: Send with Enter');
    typeIn('enter send');
    expect(rows()).toEqual(['Chat: Send with Enter']);
    document.querySelector<HTMLElement>('[role="option"]')!.click();
    expect(ran).toBe(1);
    found = [];
    surfaces.palette.set(true);
    typeIn('enter send');
    expect(rows()).toEqual([]);
});
