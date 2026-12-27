import { For, Show, createEffect, createMemo, createSignal, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Feed as InteractFeed } from '@pterror/interact-solid/2/feed';
import { feedLayout } from './feed-layout.ts';
import { END, FeedMarks, feedDrag, idOf, isInView, isSameList } from './feed-parts.tsx';
import { Icon } from './icons.tsx';
import { useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import { WholeFeed } from './whole-feed.tsx';
import type { FeedProps } from './api.ts';

/** Keeps `feed` scrolled to its end while it was there before it grew. `toEnd` takes it there. */
function followEnd(feed: HTMLElement): { toEnd: () => void; stop: () => void } {
    let height = feed.scrollHeight;
    let view = feed.clientHeight;
    let atEnd = true;
    const toEnd = () => {
        atEnd = true;
        feed.scrollTop = feed.scrollHeight;
    };
    const resized = () => {
        if (feed.scrollHeight === height && feed.clientHeight === view) return;
        height = feed.scrollHeight;
        view = feed.clientHeight;
        if (atEnd) toEnd();
    };
    // A scroll while the height changes is the feed keeping its place, not the reader leaving the end.
    const scrolled = () => {
        const near = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= END;
        if (near) atEnd = true;
        else if (feed.scrollHeight === height && feed.clientHeight === view) atEnd = false;
        else resized();
    };
    const grown = new MutationObserver(resized);
    grown.observe(feed, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
    const sized = new ResizeObserver(resized);
    sized.observe(feed);
    // Before interact's own listener, which draws and measures what came into view and so changes the height.
    feed.addEventListener('scroll', scrolled, { passive: true, capture: true });
    toEnd();
    return {
        toEnd,
        stop() {
            grown.disconnect();
            sized.disconnect();
            feed.removeEventListener('scroll', scrolled, { capture: true });
        },
    };
}

/** The APG feed pattern: articles, each named by its title and holding its own controls. */
export function Feed(props: FeedProps): JSX.Element {
    return untrack(() => props.whole === true) ? WholeFeed(props) : NearFeed(props);
}

/**
 * Articles in interact's feed, only those near the view drawn; what is in view stays in place as articles above it are
 * measured. `start` is the article active, and revealed, when it opens.
 */
function NearFeed(props: FeedProps): JSX.Element {
    const string = useTextString();
    const items = createMemo(() => [...props.items], { equals: isSameList });
    let root: HTMLElement | undefined;
    const feedElement = () => root?.querySelector<HTMLElement>('[role=feed]') ?? null;
    const articleOf = (id: string) =>
        root
            ?.querySelector(`[data-part=heading][data-item="${CSS.escape(id)}"]`)
            ?.closest<HTMLElement>('[role=article]') ?? null;
    // interact's feed takes the article active only as it starts, so an article not drawn is revealed by starting the
    // feed again with it active.
    const [opened, setOpened] = createSignal({ active: untrack(() => props.start ?? null) });
    createEffect(
        () => props.reveal,
        (reveal) => {
            if (!reveal) return;
            if ('end' in reveal) {
                const feed = feedElement();
                if (following) following.toEnd();
                else feed?.scrollTo({ top: feed.scrollHeight });
                return;
            }
            const drawn = articleOf(reveal.id);
            if (!drawn) setOpened({ active: reveal.id });
            else if (!isInView(drawn)) drawn.scrollIntoView({ block: 'center' });
        },
        { defer: true },
    );

    let following: ReturnType<typeof followEnd> | null = null;
    // Told by each feed drawn: revealing an article draws another.
    createEffect(
        () => (opened(), props.follows === true),
        (follows) => {
            const feed = feedElement();
            if (!follows || !feed) return undefined;
            const made = followEnd(feed);
            following = made;
            return () => {
                made.stop();
                following = null;
            };
        },
    );

    const { drag, dropAt } = feedDrag(props, feedElement);

    // interact draws the article itself, which is known only from what is drawn in it.
    const namesArticle = (id: string) => {
        let heading: HTMLElement | undefined;
        createEffect(
            () => props.cssAttributes?.(id) ?? {},
            (attributes) => {
                const article = heading?.closest('[role=article]');
                for (const [name, value] of Object.entries(attributes)) article?.setAttribute(name, value);
                return () => {
                    for (const name of Object.keys(attributes)) article?.removeAttribute(name);
                };
            },
        );
        return (element: HTMLElement) => {
            heading = element;
        };
    };

    return (
        <div
            data-kit="feed"
            data-follows={props.follows === true ? '' : undefined}
            ref={(element: HTMLElement) => (root = element)}
            onFocusIn={(event) => props.onFocused?.(idOf(event.target.closest('[role=article]')))}
            onFocusOut={(event) => {
                if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
                    props.onFocused?.(null);
            }}
        >
            <For each={[opened()]}>
                {(start) => (
                    <InteractFeed
                        {...{
                            get items() {
                                return items();
                            },
                            implementations: feedLayout(),
                            get label() {
                                return string(props.label);
                            },
                            titled: true,
                            active: start.active,
                            item: (id: string | number, collection: string) =>
                                collection === 'titles' ? (
                                    <span
                                        ref={namesArticle(String(id))}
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
            <FeedMarks items={items()} marks={props.marks} />
        </div>
    );
}
