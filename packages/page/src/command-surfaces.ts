import { bindingParts } from '@pterror/interact-keybinds/binding-parts';
import { bound } from '@pterror/interact-keybinds/bound';
import { keybinds } from '@pterror/interact-keybinds/keybinds';
import { modifierOpens } from '@pterror/interact-keybinds/modifier-opens';
import { categoryHeaders } from '@pterror/interact-list/category-headers';
import { dismiss } from '@pterror/interact-list/dismiss';
import { groupMount } from '@pterror/interact-list/group-mount';
import { mark } from '@pterror/interact-list/mark';
import { observable } from '@pterror/interact-list/observable';
import { popover } from '@pterror/interact-list/popover';
import { render } from '@pterror/interact-list/render';
import { cheatsheetKeys } from '@pterror/interact-menus/cheatsheet-keys';
import { commandRow } from '@pterror/interact-menus/command-row';
import { contextMenu } from '@pterror/interact-menus/context-menu';
import type { Command, Commands } from './commands.ts';
import type { FocusActions } from './focus-actions.ts';
import { keySettingsIn } from './key-settings.ts';
import { keyStrings } from './key-strings.ts';
import type { Strings } from './key-strings.ts';
import { paletteAt } from './palette.ts';

export type Anchor = { getBoundingClientRect(): { left: number; top: number; right: number; bottom: number } };

export type SurfaceOptions = {
    commands: Commands;
    focusActions: FocusActions;
    t: (text: string) => string;
    /** Rows of the palette beside the commands; each function is asked each time it opens */
    palette?: {
        /** Groups listed while nothing is typed, in place of all commands: rows, or ids of commands */
        untyped?: () => readonly (readonly (Command | string)[])[];
        /** Sought in before the commands */
        first?: () => readonly Command[];
        /** Sought in after them */
        rest?: () => readonly Command[];
        /** Finds more for a typed text; listed after `first` */
        search?: (typed: string) => Promise<readonly Command[]>;
    };
};

// Defined in public/style.css
const FLOATING = 'st-floating';

/** A command's bindings as display parts, e.g. `[['Ctrl', 'K']]` */
function partsOf(strings: Strings) {
    return (command: Pick<Command, 'keys' | 'mouse'>) => bindingParts(command, undefined, strings);
}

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
    open: ReturnType<typeof observable<boolean>>,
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
    const describe = { get: () => partsOf(strings), watch: () => () => undefined };
    const keys = cheatsheetKeys({ describe, entries: bindings, open, strings });
    const headers = categoryHeaders({ categoryOf: keys.groupOf, prefix: 'commandCheatsheet', rendered: keys });
    const rendered = render({
        create: (key) => headers.header(key) ?? document.createElement('div'),
        rendered: headers.rendered,
        facets: [
            commandRow({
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
        dismiss({ elements: [element], setOpen: open.set }),
    ];
    return () => {
        for (const stop of stops) stop();
    };
}

// `command-group-start` draws a rule above the first item of a menu group.
function drawRow(element: Element, command: Command, startsGroup: boolean) {
    element.setAttribute('class', [command.className ?? '', startsGroup ? 'command-group-start' : ''].join(' ').trim());
    const icon = element.querySelector(':scope > .command-icon');
    if (command.icon === undefined) {
        icon?.remove();
        return;
    }
    const drawn = icon ?? document.createElement('i');
    drawn.setAttribute('class', `command-icon fa-solid fa-fw ${command.icon}`);
    drawn.setAttribute('aria-hidden', 'true');
    if (!icon) element.prepend(drawn);
}

/** Palette, context menu and cheatsheet, plus the commands that open the palette and cheatsheet */
export function commandSurfaces({ commands, focusActions, t, palette = {} }: SurfaceOptions) {
    const strings = keyStrings(t);
    let groupStarts = new Set<string>();
    const paletteElement = surface('commandPalette');
    // Its general label still finds one that names what it would act on.
    const inPalette = (command: Command): Command => {
        const label = command.labelNow?.() ?? command.label;
        return label === command.label
            ? command
            : { ...command, label, aliases: [command.label, ...(command.aliases ?? [])] };
    };
    const commandPalette = paletteAt<Command>({
        hoverDelay: 0,
        rows: (from) => {
            const available = commands
                .available(from)
                .filter(({ id, hidden, unsought }) => id !== 'palette.open' && hidden !== true && unsought !== true)
                .map(inPalette);
            const byId = new Map(available.map((command) => [command.id, command]));
            const groups = palette
                .untyped?.()
                .map((group) => group.flatMap((row) => (typeof row === 'string' ? (byId.get(row) ?? []) : [row])));
            return {
                untyped: groups ?? [available],
                first: palette.first?.() ?? [],
                rest: [...available, ...(palette.rest?.() ?? [])],
            };
        },
        search: async (typed) => (await palette.search?.(typed)) ?? [],
        describe: partsOf(strings),
        decorate: (command, row) => {
            drawRow(row, command, false);
        },
        element: paletteElement,
        label: t('Command palette'),
    });
    commandPalette.field.classList.add('text_pole', 'commandPaletteField');
    // Opened by its key, the palette is in the middle of the window (public/css/tabs.css).
    const openCentered = () => {
        if (commandPalette.open.get()) commandPalette.open.set(false);
        commandPalette.field.dataset['centered'] = '';
        commandPalette.open.set(true);
    };
    let paletteButton: HTMLElement | null = null;
    /** Opens the palette below `button` with `typed` in its field; closes it if `button` opened it. */
    const toggleBelow = (button: HTMLElement, typed: string) => {
        const wasOpenedByButton = paletteButton === button;
        if (commandPalette.open.get()) commandPalette.open.set(false);
        if (wasOpenedByButton) return;
        const { left, bottom } = button.getBoundingClientRect();
        const { field } = commandPalette;
        paletteButton = button;
        commandPalette.setOpenerButton(button);
        field.dataset['belowButton'] = '';
        field.style.setProperty('--palette-button-left', `${String(left)}px`);
        field.style.setProperty('--palette-button-bottom', `${String(bottom)}px`);
        field.value = typed;
        commandPalette.open.set(true);
        field.setSelectionRange(typed.length, typed.length);
    };
    // The key that opens the palette, as bound now.
    const hint = () => {
        const keys = commands.displayedKeys('palette.open');
        commandPalette.field.placeholder = keys === undefined ? t('Search') : t('Search (${0})').replace('${0}', keys);
    };
    const stopHint = commands.watch(hint);
    const stopCentered = commandPalette.open.watch(() => {
        if (commandPalette.open.get()) return;
        delete commandPalette.field.dataset['centered'];
        delete commandPalette.field.dataset['belowButton'];
        paletteButton = null;
        commandPalette.setOpenerButton(null);
    });
    const menuElement = surface('commandMenu');
    const menu = contextMenu<Command>({
        element: menuElement,
        hoverDelay: 0,
        describe: partsOf(strings),
        decorate: (command, row) => {
            drawRow(row, command, groupStarts.has(command.id));
        },
        strings,
    });
    // What `openMenu` was given to call once the menu it opened has closed.
    let whenClosed: (() => void) | null = null;
    const tellClosed = () => {
        const tell = whenClosed;
        whenClosed = null;
        tell?.();
    };
    const stopClosed = menu.open.watch(() => {
        if (!menu.open.get()) tellClosed();
    });
    const stopSurfaceKeys = [
        keybinds(commandPalette.keys, { target: commandPalette.field }),
        keybinds(menu.keys, { target: menuElement }),
    ];
    // Handle Escape here so it doesn't also reach handlers underneath (closing a drawer). The palette's own is among its
    // keys, bound on its field.
    const stopCancels = [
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
    const sheetOpen = observable(false);
    const stopSheet = cheatsheetOver(commands, sheetElement, sheetOpen, strings);
    const stopTrigger = modifierOpens({
        delay: 250,
        open: sheetOpen,
        setOpen: sheetOpen.set,
        target: globalThis,
    });

    const stopCommands = commands.register([
        {
            category: t('General'),
            id: 'palette.open',
            keys: ['$mod+k', '$mod+shift+p'],
            label: t('Command palette'),
            icon: 'fa-terminal',
            run: () => {
                openCentered();
            },
            typing: true,
        },
        {
            category: t('General'),
            id: 'keys.show',
            keys: ['shift+slash'],
            label: t('Show Keyboard Shortcuts'),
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
        /** Opens the palette below `button` with the word that finds open tabs typed in it; closes it if open there */
        toggleTabList: (button: HTMLElement) => {
            toggleBelow(button, `${t('Tab').toLocaleLowerCase()} `);
        },
        /**
         * The palette's field, for the app to place where it is always in sight; the list opens under it. Its
         * placeholder names the key that opens the palette.
         */
        paletteField: commandPalette.field,
        /**
         * Opens below `anchor`; does nothing if `list` is empty. `closed` is called once, when the menu has closed or
         * didn't open.
         */
        openMenu: (
            anchor: Anchor,
            list: readonly Command[],
            starts: ReadonlySet<string> = new Set(),
            closed?: () => void,
        ) => {
            tellClosed();
            groupStarts = new Set(starts);
            menu.openAt(anchor, list);
            if (menu.open.get()) whenClosed = closed ?? null;
            else closed?.();
        },
        menuOpen: () => menu.open.get(),
        /** Opens menu `name` below `anchor` with its available commands (`Command.menus`) */
        openMenuOf: (anchor: Anchor, name: string) => {
            const placed = commands.placedIn(name);
            groupStarts = new Set(placed.filter(({ startsGroup }) => startsGroup).map(({ command }) => command.id));
            menu.openAt(
                anchor,
                placed.map(({ command }) => command),
            );
        },
        /** Draws the keys and aliases of each command in `element`. Returns a function that removes them */
        keySettings: (element: HTMLElement) => keySettingsIn(commands, element, { ...strings, aliases: t('Aliases') }),
        stop() {
            for (const stopCancel of stopCancels) stopCancel();
            for (const stopKeys of stopSurfaceKeys) stopKeys();
            stopCommands();
            stopHint();
            stopCentered();
            stopClosed();
            stopClose();
            stopTrigger();
            stopSheet();
            commandPalette.stop();
            menu.stop();
        },
    };
}
