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

function setup(rest?: () => readonly Command[]) {
    const commands = createCommands();
    const surfaces = commandSurfaces({
        commands,
        focusActions: createFocusActions(commands, (text) => text),
        t: (text) => text,
        ...(rest === undefined ? {} : { palette: { rest } }),
    });
    document.body.append(surfaces.paletteField);
    stops.push(() => surfaces.stop());
    return { commands, surfaces };
}

const rows = () => [...document.querySelectorAll('[role="option"]')].map((row) => row.textContent);
const typeIn = (typed: string) => {
    const field = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    field.value = typed;
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
};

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
    let ran = 0;
    let found = [{ id: 'setting:a', label: 'Chat: Send with Enter', category: 'Chat', run: () => void (ran += 1) }];
    const { commands, surfaces } = setup(() => found);
    stops.push(commands.register([remove]));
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

test('the palette finds a command by an alias after those found by label, and names the alias', () => {
    const { commands, surfaces } = setup();
    const stored: Record<string, { aliases?: readonly string[] }> = {};
    commands.keepBindingsIn({ load: () => stored, save: () => undefined });
    stops.push(
        commands.register([
            { ...remove, id: 'world', label: 'Add World', aliases: ['Lorebook'] },
            { ...remove, id: 'import', label: 'Import a lorebook' },
        ]),
    );
    commands.aliases.setOwn('import', ['grimoire']);
    surfaces.palette.set(true);
    typeIn('lore');
    expect(rows()).toEqual(['Import a lorebook', 'Add WorldLorebook']);
    expect(document.querySelector('[role="option"] .command-alias')?.textContent).toBe('Lorebook');
    typeIn('world');
    expect(rows()).toEqual(['Add World']);
    typeIn('grim');
    expect(rows()).toEqual(['Import a lorebookgrimoire']);
});

test('the palette opens from its field, under it, and closes when the field loses focus', () => {
    const { commands, surfaces } = setup();
    const before = document.createElement('button');
    document.body.append(before);
    before.focus();
    stops.push(commands.register([remove]));
    const field = surfaces.paletteField;
    const list = document.querySelector('.commandPalette')!;
    expect(field.placeholder).toContain('K');
    expect(list.matches(':popover-open')).toBe(false);
    field.focus();
    expect(list.matches(':popover-open')).toBe(true);
    expect(field.getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toContain('Remove');
    before.focus();
    expect(list.matches(':popover-open')).toBe(false);
    field.value = 'rem';
    field.dispatchEvent(new InputEvent('input', { bubbles: true }));
    expect(surfaces.palette.get()).toBe(true);
    expect(rows()).toEqual(['Remove']);
});

test('lists the commands of where focus was before the field took it, and gives focus back there', () => {
    const { commands, surfaces } = setup();
    const box = document.createElement('textarea');
    document.body.append(box);
    let ran = 0;
    stops.push(
        commands.register([{ ...remove, id: 'here', label: 'Here', run: () => void (ran += 1) }], { target: box }),
    );
    box.focus();
    surfaces.paletteField.focus();
    expect(rows()).toContain('Here');
    expect(rows()).not.toContain('CancelEsc');
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((row) => row.textContent === 'Here')!.click();
    expect(ran).toBe(1);
    expect(document.activeElement).toBe(box);
});

test('the key settings keep the aliases typed for a command, beside its keys', () => {
    const { commands, surfaces } = setup();
    let stored: Record<string, { keys?: readonly string[]; aliases?: readonly string[] }> = {};
    commands.keepBindingsIn({ load: () => stored, save: (next) => void (stored = next) });
    stops.push(commands.register([{ ...remove, id: 'world', label: 'Add World', aliases: ['Lorebook'], keys: ['a'] }]));
    const panel = document.createElement('div');
    document.body.append(panel);
    stops.push(surfaces.keySettings(panel));
    const part = () =>
        [...panel.querySelectorAll('[role="group"] > div')]
            .find((row) => row.firstElementChild?.textContent === 'Add World')!
            .querySelector('[data-keybinds="aliases"]')!;
    expect(part().textContent).toBe('Lorebook');
    const field = part().querySelector('input')!;
    field.value = ' grimoire,, book of lore ';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    expect(stored).toEqual({ world: { aliases: ['grimoire', 'book of lore'] } });
    expect(part().querySelector('input')!.value).toBe('grimoire, book of lore');
    expect(commands.all().find((command) => command.id === 'world')?.aliases).toEqual([
        'Lorebook',
        'grimoire',
        'book of lore',
    ]);
    // A change of keys writes the command's override whole; the aliases stay.
    commands.overrides.set({ world: { keys: ['b'] } });
    expect(stored).toEqual({ world: { keys: ['b'], aliases: ['grimoire', 'book of lore'] } });
    commands.overrides.set({});
    expect(stored).toEqual({ world: { aliases: ['grimoire', 'book of lore'] } });
    expect(commands.overrides.get()).toEqual({});
});
