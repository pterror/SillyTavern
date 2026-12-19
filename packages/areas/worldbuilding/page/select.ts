import { createSignal, onSettled } from 'solid-js';
import { useUi } from '@st/page/context';
import { PICKED_AT_MOST } from '../protocol.ts';
import type { SelectionView } from '../protocol.ts';
import type { Wb } from './context.ts';

type Selected = Extract<SelectionView, { book: string }>;

export type SelectionModel = {
    isSelected(entry: string): boolean;
    // Checkboxes stay visible: something is selected, or select mode is on.
    showing(): boolean;
    // Select mode: tapping an entry selects it instead of opening it.
    selecting(): boolean;
    setSelecting(on: boolean): void;
    // Checkbox press: Shift selects the range from the last pick; otherwise dragging over other boxes sets them to the
    // first box's new state.
    press(entry: string, event: PointerEvent): void;
    enter(entry: string): void;
    // Entry click: Shift selects the range from the last pick; Ctrl/Cmd or select mode toggles it. Returns true when it
    // selected, so the entry shouldn't open.
    click(entry: string, event: MouseEvent): boolean;
};

const editable = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    target.closest(
        'input:not([type="checkbox"], [type="radio"], [type="button"]), textarea, select, [contenteditable="true"], .cm-editor',
    ) !== null;

// Selection over rows or cards in draw order (each a `[data-pick]` element in `list`); one action per gesture. While
// `active`, Ctrl/Cmd+A selects all matching entries, and Escape with focus in `page` outside a field clears the
// selection, after any menu's or field's own Escape.
export function picking(
    wb: Wb,
    book: () => string,
    selection: () => Selected | null,
    list: () => HTMLElement | undefined,
    page: () => HTMLElement | undefined,
    active: () => boolean,
): SelectionModel {
    const { commands, focusActions, t } = useUi();
    let anchor: string | null = null;
    let run: { from: string; to: string; selected: boolean } | null = null;
    const [selecting, setSelecting] = createSignal(false);
    const isSelected = (entry: string) => {
        const entrySelection = selection();
        if (!entrySelection) return false;
        return entrySelection.base === 'none'
            ? entrySelection.except.includes(entry)
            : !entrySelection.except.includes(entry);
    };
    const any = () => {
        const entrySelection = selection();
        return entrySelection !== null && (entrySelection.base === 'matching' || entrySelection.except.length > 0);
    };
    const items = () => [...(list()?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])];
    const between = (from: string, to: string): string[] => {
        const order = [...new Set(items().map((item) => item.dataset['pick'] ?? ''))];
        const [a, b] = [order.indexOf(from), order.indexOf(to)];
        if (a < 0 || b < 0) return [to];
        return order.slice(Math.min(a, b), Math.max(a, b) + 1);
    };
    const mark = () => {
        const picked = new Set(run ? between(run.from, run.to) : []);
        for (const item of items()) item.classList.toggle('wb-run', picked.has(item.dataset['pick'] ?? ''));
    };
    const send = (entries: string[], selected: boolean) => {
        const unique = [...new Set(entries)].slice(0, PICKED_AT_MOST);
        if (unique.length > 0) void wb.act('worldbuilding.select', { book: book(), entries: unique, selected });
    };
    const release = () => {
        if (!run) return;
        const { from, to, selected } = run;
        run = null;
        mark();
        send(between(from, to), selected);
    };
    // Checkboxes and button inputs aren't fields here, though keybinds treats every input as one.
    const outsideFields = () => active() && !editable(document.activeElement);
    onSettled(() => {
        window.addEventListener('pointerup', release);
        const stopListening = () => {
            window.removeEventListener('pointerup', release);
        };
        const unregister = commands.register([
            {
                id: 'worldbuilding.selectAll',
                label: t('Select all matching entries'),
                category: t('Worldbuilding'),
                keys: ['$mod+a'],
                typing: true,
                when: outsideFields,
                run: () => void wb.act('worldbuilding.selectAllMatching', { book: book() }),
            },
        ]);
        const pageElement = page();
        if (!pageElement)
            return () => {
                unregister();
                stopListening();
            };
        const detach = focusActions.attach(pageElement, {
            when: () => outsideFields() && (any() || selecting()),
            cancel: () => {
                setSelecting(false);
                if (any()) void wb.act('worldbuilding.selectNone', { book: book() });
            },
        });
        return () => {
            detach();
            unregister();
            stopListening();
        };
    });
    return {
        isSelected,
        showing: () => any() || selecting(),
        selecting,
        setSelecting,
        press: (entry, event) => {
            event.preventDefault();
            const selected = !isSelected(entry);
            if (event.shiftKey && anchor !== null) {
                send(between(anchor, entry), isSelected(anchor));
                anchor = entry;
                return;
            }
            anchor = entry;
            run = { from: entry, to: entry, selected };
            mark();
        },
        enter: (entry) => {
            if (!run) return;
            run = { ...run, to: entry };
            mark();
        },
        click: (entry, event) => {
            if (event.shiftKey) {
                send(anchor === null ? [entry] : between(anchor, entry), anchor === null || isSelected(anchor));
            } else if (event.ctrlKey || event.metaKey || selecting()) {
                send([entry], !isSelected(entry));
            } else return false;
            anchor = entry;
            event.preventDefault();
            return true;
        },
    };
}
