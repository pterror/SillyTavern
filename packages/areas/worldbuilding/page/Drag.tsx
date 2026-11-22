import { Show, createSignal, onCleanup, onSettled } from 'solid-js';
import type { Accessor } from 'solid-js';
import { useUi } from '@st/page/context';
import { inTopLayer } from '@st/page/popover';
import { LOOP_CHECK_VISITS_PER_WRITE } from '../protocol.ts';
import type { ActionResult } from '@st/page/client';
import type { Grouping, Membership } from './CardMenu.tsx';
import { fill } from './words.ts';

// The drag finds where it is from the elements under the pointer: a region's own element carries these, and each cell
// of its grid `data-entry`.
export const REGION_ATTRIBUTES = (entry: string, name: string, kind: string | null) => ({
    'data-region': entry,
    'data-region-name': name,
    'data-kind': kind ?? '',
});

export type Slot = { after: string | null; before: string | null };

export type CellAt = { column: number | null; row: number | null };

// A card of a board's or grid's cell: what a drop into another cell is said as (null: that cell takes no drop), and
// the drop.
export type CellsDrag = {
    from: CellAt;
    label(from: CellAt, to: CellAt, alt: boolean): { kind: string; change: string; keepBoth: boolean } | null;
    drop(entry: string, from: CellAt, to: CellAt, keepBoth: boolean, slot: Slot): void;
};

export type Dragged = {
    entry: string;
    name: string;
    // Null for a card of a cell, which `cells` moves.
    grouping: Grouping | null;
    region: Membership;
    element: HTMLElement;
    cells?: CellsDrag;
    // The world whose own order a top-level card or row moves in, when the list is drawn in that order.
    reorders?: string;
};

// `top`: a place among the top-level cards or rows, in the world's own order; `name` is then the one it goes before.
type Over = { entry: string; name: string; element: HTMLElement; slot: Slot; cell: CellAt | null; top?: boolean };

type DragState = {
    dragged: Dragged;
    ghost: HTMLElement;
    grab: { x: number; y: number };
    at: { x: number; y: number };
    over: Over | null;
    alt: boolean;
};

const STARTS_AFTER_PX = 6;
const GHOST_WIDTH_PX = 330;

// Where among a region's own cells (not its nested regions' cells) a drop at (x, y) lands, leaving out the dragged
// entry: the cells read in their order, the drop going before the first one the point is above or left of the middle of.
// Rows (`rows`) are read top to bottom only: a drop goes before the first row the point is above the middle of.
export function slotAt(
    cells: { entry: string; rect: DOMRect }[],
    x: number,
    y: number,
    dragged: string,
    rows = false,
): Slot {
    const visible = cells.filter((cell) => cell.entry !== dragged);
    const at = visible.findIndex(({ rect }) =>
        rows ? y < rect.top + rect.height / 2 : y < rect.top || (y < rect.bottom && x < rect.left + rect.width / 2),
    );
    if (at === -1) return { after: visible.at(-1)?.entry ?? null, before: null };
    return { after: visible[at - 1]?.entry ?? null, before: visible[at]?.entry ?? null };
}

const cellsOf = (region: HTMLElement) =>
    [...region.querySelectorAll<HTMLElement>(':scope > .wb-grid > [data-entry]')].map((cell) => ({
        entry: cell.dataset['entry'] ?? '',
        rect: cell.getBoundingClientRect(),
    }));

export type DragControl = {
    press(event: PointerEvent, dragged: Dragged): void;
    moves(dragging: Pick<DragState, 'dragged' | 'over'>): boolean;
    clickIsDrop(): boolean;
    dragState: Accessor<DragState | null>;
};

export function dragControl(act: (type: string, payload: unknown) => Promise<ActionResult>): DragControl {
    const { commands, t } = useUi();
    const [dragState, setDragState] = createSignal<DragState | null>(null);
    let pressed: { dragged: Dragged; x: number; y: number; grabX: number; grabY: number } | null = null;
    // The card's click that follows a drop's release isn't an open.
    let dropped = false;

    const cellOver = (under: Element | null, x: number, y: number, dragged: Dragged, cells: CellsDrag): Over | null => {
        const element = under?.closest<HTMLElement>('[data-cell]');
        if (!element) return null;
        const [column = '', row = ''] = (element.dataset['cell'] ?? '').split(':');
        const cell = { column: column === '' ? null : Number(column), row: row === '' ? null : Number(row) };
        const moved = cell.column !== cells.from.column || cell.row !== cells.from.row;
        if (moved && !cells.label(cells.from, cell, false)) return null;
        const grid = element.querySelector<HTMLElement>(':scope .wb-cell-cards');
        const visible = grid
            ? [...grid.querySelectorAll<HTMLElement>(':scope > [data-entry]')].map((card) => ({
                  entry: card.dataset['entry'] ?? '',
                  rect: card.getBoundingClientRect(),
              }))
            : [];
        return { entry: '', name: '', element, slot: slotAt(visible, x, y, dragged.entry), cell };
    };

    const topOver = (under: Element | null, x: number, y: number, dragged: Dragged): Over | null => {
        const list = under?.closest<HTMLElement>('.wb-top, .wb-trs');
        if (!list) return null;
        const placed = [...list.querySelectorAll<HTMLElement>(':scope > [data-entry]')];
        const rows = list.classList.contains('wb-trs');
        const slot = slotAt(
            placed.map((cell) => ({ entry: cell.dataset['entry'] ?? '', rect: cell.getBoundingClientRect() })),
            x,
            y,
            dragged.entry,
            rows,
        );
        const before = placed.find((cell) => cell.dataset['entry'] === slot.before);
        return { entry: '', name: before?.dataset['name'] ?? '', element: list, slot, cell: null, top: true };
    };

    const overAt = (x: number, y: number, dragged: Dragged): Over | null => {
        const under = document.elementFromPoint(x, y);
        if (dragged.cells) return cellOver(under, x, y, dragged, dragged.cells);
        const region = under instanceof Element ? under.closest<HTMLElement>('[data-region]') : null;
        const inRegion =
            dragged.grouping !== null &&
            region !== null &&
            !dragged.element.contains(region) &&
            region.dataset['kind'] === dragged.grouping.kind;
        if (!inRegion && dragged.reorders !== undefined) return topOver(under, x, y, dragged);
        if (!dragged.grouping) return null;
        if (!region || dragged.element.contains(region)) return null;
        if (region.dataset['kind'] !== dragged.grouping.kind) return null;
        const entry = region.dataset['region'] ?? '';
        if (entry === dragged.entry) return null;
        return {
            entry,
            name: region.dataset['regionName'] ?? '',
            element: region,
            slot: slotAt(cellsOf(region), x, y, dragged.entry),
            cell: null,
        };
    };

    const moves = (dragging: Pick<DragState, 'dragged' | 'over'>): boolean => {
        const { over, dragged } = dragging;
        if (!over) return false;
        if (over.top === true) return true;
        if (over.cell && dragged.cells)
            return over.cell.column !== dragged.cells.from.column || over.cell.row !== dragged.cells.from.row;
        return over.entry !== dragged.region?.entry;
    };

    const show = (next: DragState | null) => {
        const before = dragState();
        if (before?.over && before.over.element !== next?.over?.element)
            before.over.element.classList.remove('wb-drop');
        if (next?.over && moves(next)) next.over.element.classList.add('wb-drop');
        setDragState(next);
    };

    const end = () => {
        const was = dragState();
        was?.dragged.element.classList.remove('wb-gone');
        show(null);
        pressed = null;
        window.removeEventListener('pointermove', moved, true);
        window.removeEventListener('pointerup', released, true);
        window.removeEventListener('keydown', alt, true);
        window.removeEventListener('keyup', alt, true);
    };

    const moved = (event: PointerEvent) => {
        if (!pressed) return;
        const now = dragState();
        if (!now) {
            if (Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < STARTS_AFTER_PX) return;
            const ghost = pressed.dragged.element.cloneNode(true) as HTMLElement;
            ghost.classList.remove('wb-region');
            ghost.querySelectorAll('.wb-grid, .wb-card-more, .wb-region-search').forEach((part) => part.remove());
            pressed.dragged.element.classList.add('wb-gone');
            show({
                dragged: pressed.dragged,
                ghost,
                grab: { x: Math.min(pressed.grabX, GHOST_WIDTH_PX - 20), y: pressed.grabY },
                at: { x: event.clientX, y: event.clientY },
                over: null,
                alt: event.altKey,
            });
        }
        const dragging = dragState();
        if (!dragging) return;
        show({
            ...dragging,
            at: { x: event.clientX, y: event.clientY },
            over: overAt(event.clientX, event.clientY, dragging.dragged),
            alt: event.altKey,
        });
    };

    const alt = (event: KeyboardEvent) => {
        const dragging = dragState();
        if (event.key === 'Alt' && dragging) {
            event.preventDefault();
            show({ ...dragging, alt: event.type === 'keydown' });
        }
    };
    // From the press wherever focus is: before a field's own Escape and the old page's drawers.
    onSettled(() =>
        commands.register(
            [
                {
                    id: 'worldbuilding.cancelDrag',
                    label: t('Cancel the drag'),
                    category: t('Worldbuilding'),
                    keys: ['Escape'],
                    typing: true,
                    when: () => pressed !== null,
                    run: end,
                },
            ],
            { capture: true, everywhere: true },
        ),
    );

    const released = (event: PointerEvent) => {
        const dragging = dragState();
        end();
        if (!dragging) return;
        dropped = true;
        const over = dragging.over;
        if (!over) return;
        const { dragged } = dragging;
        const keeps = event.altKey || dragging.alt;
        if (over.cell && dragged.cells) {
            dragged.cells.drop(dragged.entry, dragged.cells.from, over.cell, keeps, over.slot);
            return;
        }
        if (over.top === true && dragged.reorders !== undefined) {
            if (over.slot.after !== null || over.slot.before !== null)
                void act('worldbuilding.placeInWorldOrder', {
                    book: dragged.reorders,
                    entry: dragged.entry,
                    after: over.slot.after,
                });
            return;
        }
        if (!dragged.grouping) return;
        const relation = { book: dragged.grouping.book, entry: dragged.entry, kind: dragged.grouping.kind };
        const keepBoth = keeps;
        if (dragged.region !== null && !(keepBoth && over.entry !== dragged.region.entry))
            void act('worldbuilding.moveRelation', {
                ...relation,
                target: dragged.region.entry,
                newTarget: over.entry,
                ...over.slot,
                loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
            });
        else
            void act('worldbuilding.addRelation', {
                ...relation,
                target: over.entry,
                ...over.slot,
                weak: false,
                loopCheckLimit: LOOP_CHECK_VISITS_PER_WRITE,
            });
    };

    return {
        dragState,
        moves,
        clickIsDrop() {
            const was = dropped;
            dropped = false;
            return was;
        },
        press(event, dragged) {
            dropped = false;
            if (event.button !== 0 || dragState()) return;
            const rect = dragged.element.getBoundingClientRect();
            pressed = {
                dragged,
                x: event.clientX,
                y: event.clientY,
                grabX: event.clientX - rect.left,
                grabY: event.clientY - rect.top,
            };
            window.addEventListener('pointermove', moved, true);
            window.addEventListener('pointerup', released, true);
            window.addEventListener('keydown', alt, true);
            window.addEventListener('keyup', alt, true);
        },
    };
}

export function DragLayer(props: { control: DragControl }) {
    const { t } = useUi();
    onCleanup(() => props.control.dragState()?.dragged.element.classList.remove('wb-gone'));
    return (
        <Show when={props.control.dragState()}>
            {(dragging) => {
                const moving = () => (props.control.moves(dragging()) ? dragging().over : null);
                const cellSaid = () => {
                    const { over, dragged, alt } = dragging();
                    return over?.cell && dragged.cells ? dragged.cells.label(dragged.cells.from, over.cell, alt) : null;
                };
                return (
                    <div
                        ref={inTopLayer()}
                        class="wb-dragged"
                        style={{
                            left: `${dragging().at.x - dragging().grab.x}px`,
                            top: `${dragging().at.y - dragging().grab.y}px`,
                            width: `${GHOST_WIDTH_PX}px`,
                        }}
                        aria-hidden="true"
                    >
                        <div class="wb-dragged-card" ref={(element) => element.append(dragging().ghost)} />
                        <Show when={moving() && cellSaid()}>
                            {(said) => (
                                <div class="wb-intent">
                                    <span class="wb-intent-kind">{said().kind}</span>
                                    <b>{said().change}</b>
                                    <Show when={said().keepBoth}>
                                        <span>{t('Alt: add instead of move')}</span>
                                    </Show>
                                </div>
                            )}
                        </Show>
                        <Show when={dragging().over?.top === true && dragging().over}>
                            {(over) => (
                                <div class="wb-intent">
                                    <span class="wb-intent-kind">{t('World order')}</span>
                                    <b>{over().name === '' ? t('Last') : fill(t('Before ${0}'), over().name)}</b>
                                </div>
                            )}
                        </Show>
                        <Show when={!dragging().over?.cell && dragging().over?.top !== true && moving()}>
                            {(over) => (
                                <div class="wb-intent">
                                    <span class="wb-intent-kind">{dragging().dragged.grouping?.kindName ?? ''}</span>
                                    <b>
                                        {dragging().alt
                                            ? fill(t('Add to ${0}'), over().name)
                                            : dragging().dragged.region
                                              ? `${dragging().dragged.region?.label.text ?? ''} → ${over().name}`
                                              : `→ ${over().name}`}
                                    </b>
                                    <Show when={!dragging().alt && dragging().dragged.region}>
                                        <span>{t('Alt: add instead of move')}</span>
                                    </Show>
                                </div>
                            )}
                        </Show>
                    </div>
                );
            }}
        </Show>
    );
}
