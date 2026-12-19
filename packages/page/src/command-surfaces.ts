import { bindingParts } from '@pterror/interact-keybinds/binding-parts';
import { bound } from '@pterror/interact-keybinds/bound';
import { categoryHeaders } from '@pterror/interact-keybinds/category-headers';
import { cheatsheetKeys } from '@pterror/interact-keybinds/cheatsheet-keys';
import { cheatsheetRow } from '@pterror/interact-keybinds/cheatsheet-row';
import { cheatsheetTrigger } from '@pterror/interact-keybinds/cheatsheet-trigger';
import { contextMenu } from '@pterror/interact-keybinds/context-menu';
import { palette } from '@pterror/interact-keybinds/palette';
import { rebindKeys, rebindMouse } from '@pterror/interact-keybinds/rebind-inputs';
import { settings } from '@pterror/interact-keybinds/settings';
import type { Input } from '@pterror/interact-keybinds/settings';
import type { Strings } from '@pterror/interact-keybinds/strings';
import { cell } from '@pterror/interact-list/cell';
import { dismiss } from '@pterror/interact-list/dismiss';
import { groupMount } from '@pterror/interact-list/group-mount';
import { mark } from '@pterror/interact-list/mark';
import { popover } from '@pterror/interact-list/popover';
import { render } from '@pterror/interact-list/render';
import type { Command, Commands } from './commands.ts';
import type { FocusActions } from './focus-actions.ts';
import { keyStrings } from './key-strings.ts';

export type Anchor = { getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } };

export type SurfaceOptions = {
    commands: Commands;
    focusActions: FocusActions;
    t: (text: string) => string;
};

// Defined in public/style.css
const FLOATING = 'st-floating';

function surface(name: string): HTMLElement {
    const element = document.createElement('div');
    element.popover = 'manual';
    element.classList.add(FLOATING, name);
    document.body.append(element);
    return element;
}

/**
 * Manual popover centered on the viewport, listing effective bindings by category; unavailable ones get
 * `aria-disabled`. Never takes focus, so page bindings keep working while it shows (a shortcut pressed with the
 * modifier still held). Closes on an outside press or an unhandled Escape.
 */
function cheatsheetOver(
    commands: Commands,
    element: HTMLElement,
    open: ReturnType<typeof cell<boolean>>,
    strings: Strings,
) {
    let available = new Set<string>();
    const refreshAvailable = () => {
        if (open.get()) available = new Set(commands.available().map((command) => command.id));
    };
    // Snapshot before rendering: availability predicates may read layout, so never run them per row.
    const stopAvailable = open.watch(refreshAvailable);
    refreshAvailable();
    let current = bound(commands.schema(), commands.overrides.get());
    const stopBindings = commands.watch(() => {
        current = bound(commands.schema(), commands.overrides.get());
        refreshAvailable();
    });
    const bindings = { get: () => current, watch: commands.watch };
    const keys = cheatsheetKeys({ bindings, open, strings });
    const headers = categoryHeaders({ categoryOf: keys.groupOf, drawn: keys, prefix: 'commandCheatsheet' });
    const rendered = render({
        create: (key) => headers.header(key) ?? document.createElement('div'),
        drawn: headers.drawn,
        facets: [
            cheatsheetRow({
                entryOf: (id) => bindings.get()[id],
                parts: (entry) => bindingParts(entry, undefined, strings),
                watch: bindings.watch,
            }),
            mark({
                attribute: 'aria-disabled',
                on: 'true',
                test: {
                    has: (key) => typeof key === 'string' && !available.has(key),
                    watch: () => () => undefined,
                },
            }),
        ],
        mount: groupMount({ container: element, groupOf: headers.groupOf, labelIdOf: headers.labelIdOf }),
    });
    const viewport = {
        getBoundingClientRect: () => ({ bottom: window.innerHeight, left: 0, right: window.innerWidth, top: 0 }),
    };
    const stops = [
        stopAvailable,
        stopBindings,
        rendered.stop,
        popover({ anchor: viewport, element, open, side: 'center' }),
        dismiss({ elements: [element], to: open.set }),
    ];
    return () => {
        for (const stop of stops) stop();
    };
}

/**
 * keybinds' settings panel for non-hidden commands. Rebuilt when the schema changes, not on override changes.
 * Commands are paused while a binding is recorded.
 */
function keySettingsIn(commands: Commands, element: HTMLElement, strings: Strings): () => void {
    const recorded = (input: Input): Input => ({
        ...input,
        record: (options) => {
            const resume = commands.pause();
            const stop = input.record(options);
            return () => {
                stop();
                resume();
            };
        },
    });
    const inputs = [recorded(rebindKeys({ strings })), recorded(rebindMouse({ strings }))];
    let appliedSchema = '';
    let stop: () => void = () => undefined;
    const make = () => {
        const schema = commands.schema();
        const now = JSON.stringify(schema);
        if (now === appliedSchema) return;
        appliedSchema = now;
        stop();
        stop = settings({ element, inputs, overrides: commands.overrides, schema, strings });
    };
    make();
    const stopWatching = commands.watch(make);
    return () => {
        stopWatching();
        stop();
    };
}

// `command-group-start` draws a rule above the first item of a menu group.
function drawRow(element: Element, command: Command | undefined, startsGroup: boolean) {
    element.setAttribute(
        'class',
        [command?.className ?? '', startsGroup ? 'command-group-start' : ''].join(' ').trim(),
    );
    const icon = element.querySelector(':scope > .command-icon');
    if (command?.icon === undefined) {
        icon?.remove();
        return;
    }
    const drawn = icon ?? document.createElement('i');
    drawn.setAttribute('class', `command-icon fa-solid fa-fw ${command.icon}`);
    drawn.setAttribute('aria-hidden', 'true');
    if (!icon) element.prepend(drawn);
}

/** Palette, context menu and cheatsheet, plus the commands that open the palette and cheatsheet */
export function commandSurfaces({ commands, focusActions, t }: SurfaceOptions) {
    const strings = keyStrings(t);
    let paletteCommands = new Map<string, Command>();
    let menuCommands = new Map<string, Command>();
    let groupStarts = new Set<string>();
    const paletteElement = surface('commandPalette');
    const commandPalette = palette({
        rest: 0,
        commands: () => {
            const list = commands
                .available()
                .filter((command) => command.id !== 'palette.open' && command.hidden !== true);
            paletteCommands = new Map(list.map((command) => [command.id, command]));
            return list;
        },
        row: (id, element) => {
            drawRow(element, paletteCommands.get(id), false);
        },
        element: paletteElement,
        strings,
    });
    paletteElement.querySelector('input')?.classList.add('text_pole');
    const menuElement = surface('commandMenu');
    const menu = contextMenu({
        element: menuElement,
        rest: 0,
        row: (id, element) => {
            drawRow(element, menuCommands.get(id), groupStarts.has(id));
        },
        strings,
    });
    // Handle Escape here so it doesn't also reach handlers underneath (closing a drawer)
    const stopCancels = [
        focusActions.attach(paletteElement, {
            cancel: () => {
                commandPalette.open.set(false);
            },
        }),
        focusActions.attach(menuElement, {
            cancel: () => {
                menu.close();
            },
        }),
    ];

    const sheetElement = surface('commandCheatsheet');
    // Focusable so keyboard users can scroll a long list; opening still doesn't move focus
    sheetElement.tabIndex = 0;
    sheetElement.setAttribute('role', 'region');
    sheetElement.setAttribute('aria-label', t('Keyboard shortcuts'));
    const sheetOpen = cell(false);
    const stopSheet = cheatsheetOver(commands, sheetElement, sheetOpen, strings);
    const stopTrigger = cheatsheetTrigger({
        delay: 250,
        open: sheetOpen,
        target: globalThis,
        to: sheetOpen.set,
    });

    const stopCommands = commands.register([
        {
            category: t('General'),
            id: 'palette.open',
            keys: ['$mod+k', '$mod+shift+p'],
            label: t('Command palette'),
            icon: 'fa-terminal',
            run: () => {
                commandPalette.open.set(true);
            },
            typing: true,
        },
        {
            category: t('General'),
            id: 'keys.show',
            keys: ['shift+slash'],
            label: t('Keyboard shortcuts'),
            run: () => {
                sheetOpen.set(true);
            },
        },
    ]);
    // Capture phase, ahead of the page's Escape handlers: with the cheatsheet open, Escape closes only it
    const stopClose = commands.register(
        [
            {
                category: t('General'),
                hidden: true,
                id: 'keys.hide',
                keys: ['Escape'],
                label: t('Close keyboard shortcuts'),
                run: () => {
                    sheetOpen.set(false);
                },
                typing: true,
                when: () => sheetOpen.get(),
            },
        ],
        { capture: true },
    );

    return {
        palette: commandPalette.open,
        /** Opens below `anchor`; does nothing if `list` is empty */
        openMenu: (anchor: Anchor, list: readonly Command[], starts: ReadonlySet<string> = new Set()) => {
            menuCommands = new Map(list.map((command) => [command.id, command]));
            groupStarts = new Set(starts);
            menu.openAt(anchor, list);
        },
        menuOpen: () => menu.open.get(),
        /** Opens menu `name` below `anchor` with its available commands (`Command.menus`) */
        openMenuOf: (anchor: Anchor, name: string) => {
            const placed = commands.placedIn(name);
            menuCommands = new Map(placed.map(({ command }) => [command.id, command]));
            groupStarts = new Set(placed.filter(({ startsGroup }) => startsGroup).map(({ command }) => command.id));
            menu.openAt(
                anchor,
                placed.map(({ command }) => command),
            );
        },
        /** Returns a function that removes the panel */
        keySettings: (element: HTMLElement) => keySettingsIn(commands, element, strings),
        stop() {
            for (const stopCancel of stopCancels) stopCancel();
            stopCommands();
            stopClose();
            stopTrigger();
            stopSheet();
            commandPalette.stop();
            menu.stop();
        },
    };
}
