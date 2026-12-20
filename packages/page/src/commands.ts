import { bindingLookup } from '@pterror/interact-keybinds/binding-lookup';
import { bindingParts } from '@pterror/interact-keybinds/binding-parts';
import { bindingStore } from '@pterror/interact-keybinds/binding-store';
import { bound } from '@pterror/interact-keybinds/bound';
import { findConflict } from '@pterror/interact-keybinds/find-conflict';
import { keyParse } from '@pterror/interact-keybinds/key-parse';
import { keybinds } from '@pterror/interact-keybinds/keybinds';
import { mouseParse } from '@pterror/interact-keybinds/mouse-parse';

// Single registry of commands reachable by key, modified click, palette or context menu. Bound with keybinds; user
// overrides replace a command's default `keys`/`mouse`.

export type Command = {
    id: string;
    label: string;
    /** Classes added to the command's menu and palette rows */
    className?: string;
    /** Heading in the help list, cheatsheet and key settings */
    category: string;
    keys?: readonly string[];
    mouse?: readonly string[];
    /** Return `false` to leave the event unhandled */
    run: (event: Event) => boolean | void;
    /** When false, the command is neither listed as available nor run */
    when?: () => boolean;
    /** Keys also fire while focus is in a text field */
    typing?: boolean;
    /**
     * Bound, but omitted from the palette, cheatsheet, help list and key settings. For guards and alternate bindings
     * of a listed action (e.g. Escape outside the focused element).
     */
    hidden?: boolean;
    /** Font Awesome class, e.g. `fa-gear` */
    icon?: string;
    /** Menus listing the command; see `placedIn` */
    menus?: readonly MenuPlace[];
    /**
     * Settings page showing the command as a button: the page of page tag `tag`, while one of `backends` (connection
     * backends) is connected if given
     */
    page?: { tag: string; backends?: readonly string[] };
};

/**
 * Items of a `group` are listed together, sorted by `order`. Groups are sorted by name, so names carry their order
 * (`1-panels`, `2-chat`).
 */
export type MenuPlace = { menu: string; group: string; order: number };

export type Placement = {
    /** Defaults to the window */
    target?: EventTarget;
    capture?: boolean;
    /**
     * Also bind on each open popover or dialog, since keybinds' overlay rule blocks listeners outside it. For commands
     * acting on the focused element (confirm or cancel a field).
     */
    everywhere?: boolean;
};

export type Overrides = Readonly<
    Record<string, Readonly<{ keys?: readonly string[]; mouse?: readonly string[]; pad?: readonly string[] }>>
>;

export type BindingStorage = {
    load: () => Overrides;
    save: (overrides: Overrides) => void;
    subscribe?: (listener: (overrides: Overrides) => void) => () => void;
};

export type Conflict = { binding: string; ids: readonly string[] };

type Registration = { commands: readonly Command[]; placement: Placement };

const keyLookup = bindingLookup((step) => keyParse(step));
const mouseLookup = bindingLookup((step) => mouseParse(step));

/** Filter for bindings that parse; a stale or mistyped user binding is dropped instead of throwing for all */
function parses(lookup: (binding: string) => string) {
    return (binding: string) => {
        try {
            lookup(binding);
            return true;
        } catch {
            return false;
        }
    };
}

function parsable(command: Command): Command {
    return {
        ...command,
        ...(command.keys ? { keys: command.keys.filter(parses(keyLookup)) } : {}),
        ...(command.mouse ? { mouse: command.mouse.filter(parses(mouseLookup)) } : {}),
    };
}

/**
 * True if a modal dialog is open and `target` is outside it. The page behind a modal is inert, so its bindings must
 * not run regardless of focus; keybinds' overlay rule only checks the key event's target.
 */
function outsideModal(target: EventTarget): boolean {
    if (typeof document === 'undefined') return false;
    const modals = [...document.querySelectorAll('dialog:modal')];
    return modals.length > 0 && !modals.some((modal) => target instanceof Node && modal.contains(target));
}

/** Already handled (e.g. CodeMirror accepting a suggestion) or part of IME composition */
function taken(event: Event): boolean {
    return event.defaultPrevented || (event instanceof KeyboardEvent && event.isComposing);
}

/** Display parts per binding, e.g. `['Ctrl', 'K']` */
export function displayedBindings(command: Pick<Command, 'keys' | 'mouse'>): readonly (readonly string[])[] {
    return bindingParts({
        ...(command.keys ? { keys: command.keys.filter(parses(keyLookup)) } : {}),
        ...(command.mouse ? { mouse: command.mouse.filter(parses(mouseLookup)) } : {}),
    });
}

export type Commands = ReturnType<typeof createCommands>;

export function createCommands() {
    const registrations: Registration[] = [];
    const listeners = new Set<() => void>();
    let store = bindingStore({ load: () => ({}), save: () => undefined });
    let stopStore: () => void = () => undefined;
    const overlays = new Set<Element>();
    let stops: (() => void)[] = [];
    let watchingOverlays = false;
    let pauses = 0;

    function tell() {
        for (const listener of listeners) listener();
    }

    function withOverrides(list: readonly Command[]): Command[] {
        const overrides = store.get();
        return list.map((command) => {
            const override = Object.hasOwn(overrides, command.id) ? overrides[command.id] : undefined;
            if (!override) return command;
            return {
                ...command,
                ...(override.keys ? { keys: override.keys } : {}),
                ...(override.mouse ? { mouse: override.mouse } : {}),
            };
        });
    }

    function bindAt(list: readonly Command[], target: EventTarget, capture: boolean) {
        const bindable = withOverrides(list)
            .map(parsable)
            .filter((command) => (command.keys?.length ?? 0) > 0 || (command.mouse?.length ?? 0) > 0);
        if (bindable.length === 0) return;
        stops.push(
            keybinds(
                bindable.map((command) => ({
                    ...(command.keys ? { keys: command.keys } : {}),
                    ...(command.mouse ? { mouse: command.mouse } : {}),
                    run: (event: Event) => (taken(event) ? false : command.run(event)),
                    when: () => pauses === 0 && !outsideModal(target) && command.when?.() !== false,
                    ...(command.typing === true ? { allowInInput: true } : {}),
                })),
                { target, capture },
            ),
        );
    }

    /** One keybinds() per target and phase, commands in registration order */
    function rebind() {
        for (const stop of stops) stop();
        stops = [];
        const commandsByTarget = new Map<EventTarget, Map<boolean, Command[]>>();
        const add = (target: EventTarget, capture: boolean, list: readonly Command[]) => {
            const byPhase = commandsByTarget.get(target) ?? new Map<boolean, Command[]>();
            commandsByTarget.set(target, byPhase);
            byPhase.set(capture, [...(byPhase.get(capture) ?? []), ...list]);
        };
        for (const { commands, placement } of registrations) {
            const capture = placement.capture === true;
            add(placement.target ?? globalThis, capture, commands);
            if (placement.everywhere === true) {
                for (const overlay of overlays) add(overlay, capture, commands);
            }
        }
        for (const [target, byPhase] of commandsByTarget) {
            for (const [capture, list] of byPhase) bindAt(list, target, capture);
        }
    }

    function watchOverlays() {
        if (watchingOverlays || typeof document === 'undefined') return;
        watchingOverlays = true;
        const changed = (event: Event) => {
            const element = event.target;
            if (!(element instanceof Element)) return;
            const state = 'newState' in event ? event.newState : undefined;
            const opening = event.type === 'beforetoggle' && state === 'open';
            const closed = event.type === 'close' || (event.type === 'toggle' && state === 'closed');
            if (opening === closed) return;
            if (opening === overlays.has(element)) return;
            if (opening) overlays.add(element);
            else overlays.delete(element);
            for (const each of [...overlays]) if (!each.isConnected) overlays.delete(each);
            rebind();
        };
        for (const type of ['beforetoggle', 'toggle', 'close']) document.addEventListener(type, changed, true);
    }

    /** Returns an unregister function */
    function registerCommands(list: readonly Command[], placement: Placement = {}): () => void {
        const registration: Registration = { commands: list, placement };
        registrations.push(registration);
        if (placement.everywhere === true) watchOverlays();
        rebind();
        tell();
        return () => {
            const at = registrations.indexOf(registration);
            if (at === -1) return;
            registrations.splice(at, 1);
            rebind();
            tell();
        };
    }

    /** First registration per id, in registration order, with overrides applied */
    function allCommands(): readonly Command[] {
        const seen = new Set<string>();
        const all: Command[] = [];
        for (const { commands } of registrations) {
            for (const command of commands) {
                if (seen.has(command.id)) continue;
                seen.add(command.id);
                all.push(command);
            }
        }
        return withOverrides(all);
    }

    /** First registration per id whose `when` holds and whose target contains focus (or is the window) */
    function availableCommands(): readonly Command[] {
        const focused = typeof document === 'undefined' ? null : document.activeElement;
        const seen = new Set<string>();
        const found: Command[] = [];
        for (const { commands, placement } of registrations) {
            const target = placement.target;
            const here =
                target === undefined ||
                target === globalThis ||
                (target instanceof Node && !!focused && target.contains(focused));
            if (!here) continue;
            for (const command of commands) {
                if (seen.has(command.id) || command.when?.() === false) continue;
                seen.add(command.id);
                found.push(command);
            }
        }
        return withOverrides(found);
    }

    /** Available commands in `menu`, sorted by group then order; `startsGroup` marks the first of each later group */
    function placedIn(menu: string): { command: Command; startsGroup: boolean }[] {
        const placed = availableCommands().flatMap((command) => {
            const place = command.menus?.find((each) => each.menu === menu);
            return place ? [{ command, place }] : [];
        });
        placed.sort((a, b) => {
            const group = a.place.group.localeCompare(b.place.group);
            return group === 0 ? a.place.order - b.place.order : group;
        });
        return placed.map(({ command, place }, index) => ({
            command,
            startsGroup: index > 0 && placed[index - 1]!.place.group !== place.group,
        }));
    }

    function watchCommands(listener: () => void): () => void {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }

    /** Until called, overrides live only in memory */
    function keepBindingsIn(storage: BindingStorage) {
        stopStore();
        store = bindingStore(storage);
        stopStore = store.watch(() => {
            rebind();
            tell();
        });
        rebind();
        tell();
    }

    /** Override store in the shape keybinds' settings and rebind expect */
    const bindingOverrides = {
        get: () => store.get(),
        set: (overrides: Overrides) => {
            store.set(overrides);
        },
        watch: (listener: () => void) => store.watch(listener),
    };

    type Entry = { label: string; category: string; keys?: readonly string[]; mouse?: readonly string[] };

    /** Default bindings of the first registration per id */
    function entries(withHidden: boolean): Record<string, Entry> {
        const seen = new Set<string>();
        const schema: Record<string, Entry> = {};
        for (const { commands } of registrations) {
            for (const command of commands) {
                if (seen.has(command.id)) continue;
                seen.add(command.id);
                if (command.hidden === true && !withHidden) continue;
                schema[command.id] = {
                    label: command.label,
                    category: command.category,
                    ...(command.keys ? { keys: command.keys } : {}),
                    ...(command.mouse ? { mouse: command.mouse } : {}),
                };
            }
        }
        return schema;
    }

    /** Schema for keybinds' settings and cheatsheet; excludes hidden commands */
    function commandSchema(): Record<string, Entry> {
        return entries(false);
    }

    /**
     * Bindings shared by more than one command, per keybinds' conflict check over effective bindings. Includes pairs
     * whose `when` never overlap (Escape for a field and a drawer); registration order and `when` decide which runs.
     * Hidden commands are bound, so they count.
     */
    function bindingConflicts(): readonly Conflict[] {
        const bindings = bound(entries(true), store.get());
        const found = new Map<string, Set<string>>();
        for (const [id, entry] of Object.entries(bindings)) {
            for (const [field, lookup] of [
                ['keys', keyLookup],
                ['mouse', mouseLookup],
            ] as const) {
                for (const binding of entry[field] ?? []) {
                    const other = findConflict(bindings, { binding, except: id, field, lookup });
                    if (other === undefined) continue;
                    const key = `${field}:${lookup(binding)}`;
                    const ids = found.get(key) ?? new Set<string>();
                    ids.add(id).add(other);
                    found.set(key, ids);
                }
            }
        }
        return [...found].map(([binding, ids]) => ({ binding, ids: [...ids] }));
    }

    /** Suspends all bindings (while recording a new one) until the returned function is called */
    function pause(): () => void {
        pauses += 1;
        let resumed = false;
        return () => {
            if (resumed) return;
            resumed = true;
            pauses -= 1;
        };
    }

    /** First binding formatted for this platform, e.g. `Ctrl+Space` */
    function displayedKeys(id: string): string | undefined {
        const command = allCommands().find((each) => each.id === id);
        return command === undefined ? undefined : displayedBindings(command)[0]?.join('+');
    }

    return {
        register: registerCommands,
        pause,
        all: allCommands,
        displayedKeys,
        available: availableCommands,
        placedIn,
        watch: watchCommands,
        keepBindingsIn,
        overrides: bindingOverrides,
        schema: commandSchema,
        conflicts: bindingConflicts,
    };
}
