import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Feed as InteractFeed } from '@pterror/interact-solid/2/feed';
import { Icon } from './icons.tsx';
import { useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { FeedProps } from './api.ts';

// How many articles interact reads at least per page; the articles are in memory, so the feed reads them all at
// once, and windowing still draws only those near the view.
const PAGE = 10;
// How near the feed's top or bottom edge a drag scrolls it, and by how much per move, in CSS pixels.
const EDGE = 40;
const EDGE_STEP = 20;

type Drop = { id: string; side: 'before' | 'after' };

/**
 * Articles in interact's feed (the APG feed pattern), each named by its title and holding its own controls; only
 * those near the view are drawn, and what is in view stays in place as articles above it are measured. `start` is the
 * article active, and revealed, when it opens.
 */
export function Feed(props: FeedProps): JSX.Element {
    const string = useTextString();
    const items = createMemo(() => [...props.items], {
        equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
    });
    let root: HTMLElement | undefined;
    const feedElement = () => root?.querySelector<HTMLElement>('[role=feed]') ?? null;
    const articleOf = (id: string) =>
        root
            ?.querySelector(`[data-part=heading][data-item="${CSS.escape(id)}"]`)
            ?.closest<HTMLElement>('[role=article]') ?? null;
    const idOf = (article: Element | null) =>
        article?.querySelector<HTMLElement>('[data-part=heading][data-item]')?.dataset['item'] ?? null;

    // interact's feed takes the article active only as it starts, so an article not drawn is revealed by starting the
    // feed again with it active.
    const [opened, setOpened] = createSignal({ active: untrack(() => props.start ?? null) });
    createEffect(
        () => props.reveal,
        (reveal) => {
            if (!reveal) return;
            const drawn = articleOf(reveal.id);
            if (drawn) drawn.scrollIntoView({ block: 'center' });
            else setOpened({ active: reveal.id });
        },
        { defer: true },
    );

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

    const rankOf = createMemo(() => new Map(items().map((id, at) => [id, at])));
    const marks = createMemo(() => {
        const count = items().length;
        if (count === 0) return [];
        const at = new Map<number, boolean>();
        for (const mark of props.marks ?? []) {
            const rank = rankOf().get(mark.id);
            if (rank === undefined) continue;
            const top = Math.round((rank / count) * 1000) / 10;
            at.set(top, (at.get(top) ?? false) || mark.current === true);
        }
        return [...at].map(([top, current]) => ({ top, current }));
    });

    return (
        <div data-kit="feed" ref={(element: HTMLElement) => (root = element)}>
            <For each={[opened()]}>
                {(start) => (
                    <InteractFeed
                        {...{
                            get items() {
                                return items();
                            },
                            get pageSize() {
                                return Math.max(PAGE, items().length);
                            },
                            get label() {
                                return string(props.label);
                            },
                            titled: true,
                            active: start.active,
                            item: (id: string | number, collection: string) =>
                                collection === 'titles' ? (
                                    <span
                                        data-part="heading"
                                        data-item={String(id)}
                                        data-drop={dropAt(String(id), 'before')}
                                    >
                                        <Show when={props.reorder?.can(String(id))}>
                                            <span
                                                data-part="drag"
                                                aria-hidden="true"
                                                onPointerDown={(event) => drag(String(id), event)}
                                            >
                                                <Icon name="drag" />
                                            </span>
                                        </Show>
                                        {drawChild(props.title(String(id)))}
                                    </span>
                                ) : (
                                    <span data-part="body" data-drop={dropAt(String(id), 'after')}>
                                        {drawChild(props.article(String(id)))}
                                    </span>
                                ),
                        }}
                    />
                )}
            </For>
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
        </div>
    );
}
