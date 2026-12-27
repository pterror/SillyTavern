import { For, Show, createMemo, createSignal, onCleanup } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { FeedProps } from './api.ts';

// How near the feed's top or bottom edge a drag scrolls it, and by how much per move, in CSS pixels.
const EDGE = 40;
const EDGE_STEP = 20;

/** How far from its end a feed still counts as at it, in CSS pixels. */
export const END = 16;

type Drop = { id: string; side: 'before' | 'after' };

export const isSameList = (a: readonly string[], b: readonly string[]): boolean =>
    a === b || (a.length === b.length && a.every((id, at) => id === b[at]));

/** The id of the article an element is, as its heading says it. */
export const idOf = (article: Element | null): string | null =>
    article?.querySelector<HTMLElement>('[data-part=heading][data-item]')?.dataset['item'] ?? null;

/** Whether all of `article` is in its feed's view, or it fills the view: revealing it then moves nothing. */
export function isInView(article: HTMLElement): boolean {
    const view = article.closest('[role=feed]')?.getBoundingClientRect();
    if (view === undefined) return false;
    const { top, bottom } = article.getBoundingClientRect();
    return (top >= view.top && bottom <= view.bottom) || (top <= view.top && bottom >= view.bottom);
}

/**
 * Reordering by a drag on an article's handle. `drag`: the handle's press. `drop`: where a drop would put the dragged
 * article; `dropAt`: whether that is on a side of an article, as the value of the attribute that marks it.
 */
export function feedDrag(props: FeedProps, feedElement: () => HTMLElement | null) {
    const [drop, setDrop] = createSignal<Drop | null>(null);
    let stopDrag: (() => void) | null = null;
    onCleanup(() => stopDrag?.());
    const drag = (id: string, event: PointerEvent) => {
        const reorder = props.reorder;
        if (!reorder || event.button !== 0) return;
        event.preventDefault();
        const handle = event.currentTarget as HTMLElement;
        handle.setPointerCapture(event.pointerId);
        const move = (at: PointerEvent) => {
            const article = document.elementFromPoint(at.clientX, at.clientY)?.closest('[role=article]') ?? null;
            const target = idOf(article);
            if (article && target !== null && target !== id && reorder.onto(id, target)) {
                const box = article.getBoundingClientRect();
                setDrop({ id: target, side: at.clientY < box.top + box.height / 2 ? 'before' : 'after' });
            } else if (target === id) {
                setDrop(null);
            }
            const feed = feedElement();
            const box = feed?.getBoundingClientRect();
            if (feed && box) {
                if (at.clientY < box.top + EDGE) feed.scrollBy(0, -EDGE_STEP);
                else if (at.clientY > box.bottom - EDGE) feed.scrollBy(0, EDGE_STEP);
            }
        };
        const stop = () => {
            handle.removeEventListener('pointermove', move);
            handle.removeEventListener('pointerup', up);
            handle.removeEventListener('pointercancel', stop);
            stopDrag = null;
            setDrop(null);
        };
        const up = () => {
            const target = drop();
            stop();
            if (target) void reorder.move(id, target.side === 'before' ? { before: target.id } : { after: target.id });
        };
        stopDrag?.();
        stopDrag = stop;
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', stop);
    };
    const dropAt = (id: string, side: Drop['side']) => {
        const now = drop();
        return now?.id === id && now.side === side ? '' : undefined;
    };
    return { drag, drop, dropAt };
}

/** The strip beside a feed that marks articles at their share of the order. */
export function FeedMarks(props: { items: readonly string[]; marks: FeedProps['marks'] }): JSX.Element {
    const marks = createMemo(() => {
        const marked = props.marks ?? [];
        const count = props.items.length;
        if (count === 0 || marked.length === 0) return [];
        const rankOf = new Map(props.items.map((id, at) => [id, at]));
        const at = new Map<number, boolean>();
        for (const mark of marked) {
            const rank = rankOf.get(mark.id);
            if (rank === undefined) continue;
            const top = Math.round((rank / count) * 1000) / 10;
            at.set(top, (at.get(top) ?? false) || mark.current === true);
        }
        return [...at].map(([top, current]) => ({ top, current }));
    });
    return (
        <Show when={marks().length > 0}>
            <span data-part="marks" aria-hidden="true">
                <For each={marks()}>
                    {(mark) => (
                        <span
                            data-part="mark"
                            data-current={mark.current ? '' : undefined}
                            style={{ 'inset-block-start': `${mark.top}%` }}
                        />
                    )}
                </For>
            </span>
        </Show>
    );
}
