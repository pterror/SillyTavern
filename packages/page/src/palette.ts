import { activeDescendant } from '@pterror/interact-list/active-descendant';
import { arrayList } from '@pterror/interact-list/array-list';
import { arrayStep } from '@pterror/interact-list/array-step';
import { dismiss } from '@pterror/interact-list/dismiss';
import { flowMount } from '@pterror/interact-list/flow-mount';
import { hoverIntent } from '@pterror/interact-list/hover-intent';
import { ids } from '@pterror/interact-list/ids';
import { mark } from '@pterror/interact-list/mark';
import { move } from '@pterror/interact-list/move';
import { observable } from '@pterror/interact-list/observable';
import { popover } from '@pterror/interact-list/popover';
import { render } from '@pterror/interact-list/render';
import { reveal } from '@pterror/interact-list/reveal';
import { wrapStep } from '@pterror/interact-list/wrap-step';
import { commandRow } from '@pterror/interact-menus/command-row';
import { find, soughtOf } from './palette-match.ts';
import type { Sought } from './palette-match.ts';

// The command palette, wired from interact's pieces the way its palette() is (which leaves an app that wants a piece
// otherwise to do so). Two things differ. Its field is outside the list's popover, so the app can keep it in sight:
// focusing it, pressing it or typing in it opens the list under it. And a command is also found by its aliases.

export type PaletteCommand = {
    id: string;
    label: string;
    aliases?: readonly string[];
    /** What the row is, said after its label where the label alone doesn't */
    note?: string;
    /** Words for the type of thing the row is ("tab"): each, typed whole, finds it whatever its label */
    typeWords?: readonly string[];
    /** Its label alone doesn't find it, as another row with that label does the same */
    foundOnlyByTypeWord?: boolean;
    run: (event: Event) => unknown;
    when?: () => boolean;
};

/** What one opening lists */
export type PaletteRows<C> = {
    /** While nothing is typed: groups, each set off from the one before */
    untyped: readonly (readonly C[])[];
    /** Sought in once something is typed, in this order; what `search` finds goes between the two */
    first: readonly C[];
    rest: readonly C[];
};

export type PaletteOptions<C extends PaletteCommand> = {
    /** Gets the list; shown as a popover under the field */
    element: HTMLElement;
    /** Asked for at each opening. `from`: where focus was before the field took it */
    rows: (from: Element | null) => PaletteRows<C>;
    /** More to seek in for a typed text, listed when it comes */
    search?: ((typed: string) => Promise<readonly C[]>) | undefined;
    /** A command's bindings as display parts */
    describe: (command: C) => readonly (readonly string[])[];
    /** Called with a command's row once it is filled */
    decorate?: (command: C, row: Element) => void;
    /** Names the field and the list */
    label: string;
    /** ms the pointer rests on a row before it is active */
    hoverDelay?: number;
};

const NONE: readonly string[] = [];
const NO_ALIAS: ReadonlyMap<string, string> = new Map();
const NO_STARTS: ReadonlySet<string> = new Set();

/**
 * `field` is made here and placed by the app; `keys` are the palette's moves as bindings for it. A row is a
 * `role=option` with the command's label and bindings; one found by an alias has that alias in a `.command-alias`
 * after its label.
 */
export function paletteAt<C extends PaletteCommand>(options: PaletteOptions<C>) {
    const { element, describe, decorate, label } = options;
    const prefix = 'command-palette';
    const open = observable(false);
    const byId = new Map<string, C>();
    /** What this opening seeks in, around what `search` found last, and what it lists while nothing is typed */
    let first: readonly Sought[] = [];
    let searched: readonly Sought[] = [];
    let rest: readonly Sought[] = [];
    let untyped: readonly string[] = NONE;
    /** The rows that begin a group while nothing is typed */
    let groupStarts = NO_STARTS;
    const starts = observable(NO_STARTS);
    /** The search under way; one that ends after another began, or the list closed, is dropped */
    let searching = 0;
    /** Whether the person chose the active row; until then it is the first */
    let hasMoved = false;
    /** The alias each row was found by */
    let foundBy = NO_ALIAS;
    const aliasWatchers = new Set<(keys?: readonly string[]) => void>();
    /** Where focus was at this opening; `undefined` while closed, or until the opening reads it */
    let origin: Element | null | undefined;

    const field = document.createElement('input');
    field.type = 'text';
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-expanded', 'false');
    field.setAttribute('aria-autocomplete', 'list');
    field.setAttribute('aria-controls', `${prefix}-list`);
    field.setAttribute('aria-label', label);
    field.autocomplete = 'off';
    field.spellcheck = false;
    const list = document.createElement('div');
    list.id = `${prefix}-list`;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    element.append(list);

    const shown = arrayList<string>(NONE);
    const active = shown.track(undefined, 'next');
    const moves = move({ get: active.get, step: wrapStep(arrayStep(shown.keys)), set: active.set });
    const numbers = new Map<string, number>();
    const idOf = (id: string) => {
        const number = numbers.get(id) ?? numbers.size;
        numbers.set(id, number);
        return `${prefix}-${String(number)}`;
    };

    /** Lists what the field's text finds */
    const listFound = () => {
        const typed = field.value.trim();
        const before = foundBy;
        let found: readonly string[];
        if (typed === '') {
            found = untyped;
            foundBy = NO_ALIAS;
        } else {
            const result = find([...first, ...searched, ...rest], typed);
            found = result.ids;
            foundBy = result.by;
        }
        starts.set(typed === '' ? groupStarts : NO_STARTS);
        shown.set(found);
        if (before.size > 0 || foundBy.size > 0) {
            const changed = found.filter((id) => before.get(id) !== foundBy.get(id));
            if (changed.length > 0) for (const watcher of aliasWatchers) watcher(changed);
        }
        return found;
    };
    /** Lists what the field's text finds, makes the first row active, and searches for more */
    const seek = () => {
        active.set(listFound()[0]);
        hasMoved = false;
        const typed = field.value.trim();
        const mine = (searching += 1);
        if (typed === '' || options.search === undefined) return;
        void options.search(typed).then((found) => {
            if (mine !== searching) return;
            const more = found.filter(
                (command) => !byId.has(command.id) || searched.some(({ id }) => id === command.id),
            );
            for (const command of more) byId.set(command.id, command);
            searched = more.map(soughtOf);
            const listed = listFound();
            if (!hasMoved) active.set(listed[0]);
        });
    };

    const handle = render<string>({
        create() {
            const option = document.createElement('div');
            option.setAttribute('role', 'option');
            return option;
        },
        rendered: shown,
        facets: [
            ids(idOf),
            commandRow<C>({
                entryOf: (id) => byId.get(id),
                parts: describe,
                watch: () => () => undefined,
                ...(decorate === undefined ? {} : { decorate }),
            }),
            {
                apply(id, row) {
                    const name = row.querySelector(':scope > span');
                    name?.querySelector(':scope > .command-alias')?.remove();
                    const alias = foundBy.get(id) ?? byId.get(id)?.note;
                    if (name === null || alias === undefined) return;
                    const shownAlias = document.createElement('small');
                    shownAlias.className = 'command-alias';
                    shownAlias.textContent = alias;
                    name.append(shownAlias);
                },
                watch(listener) {
                    aliasWatchers.add(listener);
                    return () => {
                        aliasWatchers.delete(listener);
                    };
                },
            },
            activeDescendant({ active, element: field, idOf }),
            mark({ attribute: 'data-active', on: '', test: active }),
            mark({
                attribute: 'data-starts-group',
                on: '',
                test: { has: (id) => starts.get().has(id), watch: (listener) => starts.watch(() => listener()) },
            }),
            mark({ attribute: 'aria-selected', off: 'false', on: 'true', test: active }),
            reveal(active),
        ],
        mount: flowMount(list),
    });

    const opened = () => {
        if (origin === undefined) origin = document.activeElement === field ? null : document.activeElement;
        const rows = options.rows(origin);
        // Those that apply, each once; one listed in several places is one row.
        const taken = (commands: readonly C[]) => {
            const ids = new Set<string>();
            for (const command of commands) {
                if (!byId.has(command.id) && command.when?.() !== false) byId.set(command.id, command);
                if (byId.has(command.id)) ids.add(command.id);
            }
            return [...ids];
        };
        const soughtIn = (commands: readonly C[]) => taken(commands).map((id) => soughtOf(byId.get(id)!));
        const groups = rows.untyped.map(taken).filter((group) => group.length > 0);
        untyped = groups.flat();
        groupStarts = new Set(groups.slice(1).map((group) => group[0]!));
        first = soughtIn(rows.first);
        const named = new Set(first.map(({ id }) => id));
        rest = soughtIn(rows.rest).filter(({ id }) => !named.has(id));
        seek();
        field.focus();
    };
    /** A press on any of these leaves the list open. `dismiss` reads it at each press. */
    const keepsOpen: Element[] = [element, field];
    let openerButton: Element | null = null;
    /** `leaving`: focus is going elsewhere by itself, so it isn't given back */
    let leaving = false;
    const closed = () => {
        const from = origin;
        origin = undefined;
        byId.clear();
        first = [];
        searched = [];
        rest = [];
        searching += 1;
        untyped = NONE;
        foundBy = NO_ALIAS;
        field.value = '';
        shown.set(NONE);
        if (leaving || document.activeElement !== field) return;
        if (from instanceof HTMLElement && from.isConnected) from.focus();
        // Focus in the field means the list is open; with nowhere to give it back to, it is dropped.
        if (document.activeElement === field) field.blur();
    };
    const openFrom = (from: Element | null) => {
        if (open.get()) return;
        origin = from === field ? null : from;
        open.set(true);
    };

    const run = (id: string | undefined, event: Event) => {
        const command = id === undefined ? undefined : byId.get(id);
        if (command === undefined) return;
        open.set(false);
        if (command.when?.() !== false) command.run(event);
    };
    const clicked = (event: Event) => {
        const item = handle.itemOf(event.target);
        if (item !== undefined) run(item.key, event);
    };
    // A press in the list leaves focus in the field: the list closes when the field loses it.
    const pressed = (event: Event) => {
        event.preventDefault();
    };
    // Before focus moves, so the commands are those of where the person was.
    const fieldPressed = () => {
        openFrom(document.activeElement);
    };
    const focused = (event: FocusEvent) => {
        openFrom(event.relatedTarget instanceof Element ? event.relatedTarget : null);
    };
    const blurred = () => {
        // Another window taking focus closes nothing; the field has focus again when this one is back.
        if (!field.ownerDocument.hasFocus()) return;
        leaving = true;
        open.set(false);
        leaving = false;
    };
    const typed = () => {
        if (open.get()) seek();
        else openFrom(null);
    };
    list.addEventListener('click', clicked);
    element.addEventListener('mousedown', pressed);
    field.addEventListener('pointerdown', fieldPressed);
    field.addEventListener('focus', focused);
    field.addEventListener('blur', blurred);
    field.addEventListener('input', typed);

    // Where the app's styles lay the open field over the page (`position: fixed`), it is in the top layer as the list is,
    // so what is done for overlays is done for it too (`cutBehind`).
    const lift = () => {
        if (getComputedStyle(field).position !== 'fixed') return;
        field.popover = 'manual';
        field.showPopover();
    };
    // Without the attribute it is no popover, which would be hidden while closed.
    const lower = () => {
        if (field.popover === null) return;
        field.hidePopover();
        field.popover = null;
    };
    const stops = [
        handle.stop,
        open.watch(() => {
            field.setAttribute('aria-expanded', String(open.get()));
            if (open.get()) {
                lift();
                opened();
            } else {
                closed();
                lower();
            }
        }),
        popover({ anchor: field, element, open, side: 'below' }),
        dismiss({ elements: keepsOpen, setOpen: open.set }),
        hoverIntent({
            element: list,
            itemOf: handle.itemOf,
            onHover: (id) => {
                hasMoved = true;
                active.set(id);
            },
            ...(options.hoverDelay === undefined ? {} : { delay: options.hoverDelay }),
        }),
    ];
    const by = (n: number) => {
        if (open.get()) {
            hasMoved = true;
            void moves.by(n);
        } else openFrom(null);
    };
    const setOpenerButton = (button: Element | null) => {
        openerButton?.removeEventListener('mousedown', pressed);
        openerButton = button;
        keepsOpen.splice(2, 1, ...(button === null ? [] : [button]));
        button?.addEventListener('mousedown', pressed);
    };
    return {
        open,
        field,
        /** The button that opened the list, if one did: a press on it doesn't close the list, so the button can */
        setOpenerButton,
        keys: [
            {
                allowInInput: true as const,
                id: 'palette.close',
                keys: ['Escape'],
                run: () => {
                    open.set(false);
                },
                when: () => open.get(),
            },
            {
                allowInInput: true as const,
                id: 'palette.next',
                keys: ['ArrowDown'],
                run: () => {
                    by(1);
                },
            },
            {
                allowInInput: true as const,
                id: 'palette.previous',
                keys: ['ArrowUp'],
                run: () => {
                    by(-1);
                },
            },
            {
                allowInInput: true as const,
                id: 'palette.run',
                keys: ['Enter', '$mod+Enter'],
                run: (event: Event) => {
                    run(active.get(), event);
                },
            },
        ],
        stop() {
            open.set(false);
            setOpenerButton(null);
            list.removeEventListener('click', clicked);
            element.removeEventListener('mousedown', pressed);
            field.removeEventListener('pointerdown', fieldPressed);
            field.removeEventListener('focus', focused);
            field.removeEventListener('blur', blurred);
            field.removeEventListener('input', typed);
            for (const stop of stops) stop();
            field.remove();
            list.remove();
        },
    };
}
