import { For, Show, createEffect, createMemo, createSignal, createUniqueId, flush, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { END, FeedMarks, feedDrag, idOf, isInView, isSameList } from './feed-parts.tsx';
import { Icon } from './icons.tsx';
import { ReachProvider, SeenProvider } from './reach.ts';
import { useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { FeedProps } from './api.ts';

// How many articles are drawn at a time until they fill the view, and in the first slice after.
const FIRST = 8;
// How long the articles that fill the view may take as the feed opens, in milliseconds; the rest come in slices.
const OPEN_MS = 100;
// How long a slice of articles may hold the page, in milliseconds: half a frame at 60 a second.
const SLICE_MS = 8;
// The most articles in a slice, however fast the last one was.
const MOST = 256;
// How long until the next slice while the page isn't shown and no frames are drawn, in milliseconds.
const UNSEEN_MS = 50;
// How many articles a group holds as the feed fills. An article put before others moves every sibling after it, so
// the articles are siblings a group at a time: one more then moves those of its group and the groups after, not
// every article of the feed.
const GROUP = 32;
// How long an article stays in reach once the pointer and focus have left it, in milliseconds: a pointer that
// crosses the feed doesn't make and unmake the controls of each article it passes.
const REST_MS = 2000;
/** How many articles a whole feed is measured with (docs/design/chat-page.md); past it, it says so. */
export const MEASURED = 10_000;

const NONE: Readonly<Record<string, string>> = {};
const TAKES_FOCUS = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]';

/**
 * Where the articles drawn, `before.slice(from, to)`, are in `now`: from the first of them still there to the last, as
 * `[from, to]`. null if none is.
 */
export function stretchIn(
    before: readonly string[],
    now: readonly string[],
    from: number,
    to: number,
): [number, number] | null {
    if (from >= to) return null;
    const grew = now.length - before.length;
    // Where it was, or as far from there as the list grew: what adding and removing at either end come to, found
    // without looking through the list.
    const near = (at: number) => {
        const id = before[at];
        return now[at] === id ? at : now[at + grew] === id ? at + grew : -1;
    };
    let first = -1;
    for (let at = from; at < to && first < 0; at++) first = near(at);
    let last = -1;
    for (let at = to - 1; at >= from && last < 0; at--) last = near(at);
    if (first < 0 || last < 0) {
        const places = new Map(now.map((id, at) => [id, at]));
        first = now.length;
        last = -1;
        for (let at = from; at < to; at++) {
            const place = places.get(before[at]!);
            if (place === undefined) continue;
            first = Math.min(first, place);
            last = Math.max(last, place);
        }
        if (last < 0) return null;
    }
    return first <= last ? [first, last + 1] : [last, first + 1];
}

type Group = { readonly key: number; readonly ids: readonly string[] };

/**
 * The articles drawn, a group at a time, each group with a key it keeps. `next(ids)` gives the groups of `ids`, in
 * their order: an article stays in its group for as long as it is drawn, a new one joins the group of the one before
 * it, and a group whose articles are the same is the same object. `grown(before, after)` does it for a list that only
 * got longer, by those at its start and those at its end, without looking at the rest.
 */
export function grouping() {
    const keyOf = new Map<string, number>();
    let keys = 0;
    let groups: Group[] = [];
    const sameIds = (a: readonly string[], b: readonly string[]) =>
        a.length === b.length && a.every((id, at) => id === b[at]);
    return {
        next(ids: readonly string[]): readonly Group[] {
            const were = new Map(groups.map((group) => [group.key, group]));
            const made: { key: number; ids: string[] }[] = [];
            const closed = new Set<number>();
            const now = new Map<string, number>();
            for (const id of ids) {
                const last = made.at(-1);
                let key = keyOf.get(id);
                // Moved away from its group, which went on without it: it is drawn anew where it is now.
                if (key !== undefined && key !== last?.key && closed.has(key)) key = undefined;
                if (key === undefined) {
                    if (last !== undefined && last.ids.length < 2 * GROUP) key = last.key;
                    else key = ++keys;
                }
                if (key === last?.key) last.ids.push(id);
                else {
                    if (last !== undefined) closed.add(last.key);
                    made.push({ key, ids: [id] });
                }
                now.set(id, key);
            }
            keyOf.clear();
            for (const [id, key] of now) keyOf.set(id, key);
            groups = made.map((group) => {
                const was = were.get(group.key);
                return was !== undefined && sameIds(was.ids, group.ids) ? was : group;
            });
            return groups;
        },
        grown(before: readonly string[], after: readonly string[]): readonly Group[] {
            const grew = [...groups];
            // The nearest first, so that a group fills from the articles drawn towards the new ones.
            for (let at = before.length - 1; at >= 0; at--) {
                const id = before[at]!;
                const first = grew[0];
                if (first === undefined || first.ids.length >= GROUP) grew.unshift({ key: ++keys, ids: [id] });
                else grew[0] = { key: first.key, ids: [id, ...first.ids] };
                keyOf.set(id, grew[0]!.key);
            }
            for (const id of after) {
                const last = grew.at(-1);
                if (last === undefined || last.ids.length >= GROUP) grew.push({ key: ++keys, ids: [id] });
                else grew[grew.length - 1] = { key: last.key, ids: [...last.ids, id] };
                keyOf.set(id, grew.at(-1)!.key);
            }
            groups = grew;
            return groups;
        },
    };
}

/** Moves focus to what takes it after the feed, or before it. Whether anything did. */
function focusBeside(feed: HTMLElement, isAfter: boolean): boolean {
    const side = isAfter ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
    const beside = [...document.querySelectorAll<HTMLElement>(TAKES_FOCUS)].filter(
        (each) =>
            (feed.compareDocumentPosition(each) & side) !== 0 &&
            !feed.contains(each) &&
            !each.contains(feed) &&
            each.tabIndex >= 0 &&
            !each.hasAttribute('disabled') &&
            each.closest('[inert], [hidden]') === null &&
            each.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }) !== false,
    );
    const to = isAfter ? beside[0] : beside.at(-1);
    to?.focus();
    return to !== undefined;
}

/**
 * The feed with every article in the document, in the order of `items`, laid out by the browser: none is taken out or
 * stood in for while the feed is drawn, so the browser's own find reaches all of them and nothing is measured here.
 * As it opens, and whenever articles come that it hasn't drawn, it draws those at the view first and the rest a slice
 * a frame, on the far side of what is drawn; what is in view stays where it is meanwhile, and `aria-busy` says so.
 * With `follows` the view is at the end, so the last articles come first.
 */
export function WholeFeed(props: FeedProps): JSX.Element {
    const string = useTextString();
    const follows = untrack(() => props.follows === true);
    const canReorder = untrack(() => props.reorder !== undefined);
    const hasCss = untrack(() => props.cssAttributes !== undefined);
    const prefix = `feed-${createUniqueId().replaceAll(/[^\w-]/g, '')}`;
    let titles = 0;
    let root!: HTMLElement;
    let feed!: HTMLElement;
    let all!: HTMLElement;
    const articles = new Map<string, HTMLElement>();
    const items = createMemo(() => props.items, { equals: isSameList });

    // The articles drawn are one stretch of `known`, from `from` up to `to`. It ends where the view opens: at the
    // end in a feed that follows it, else at the start.
    let known: readonly string[] = [];
    let from = 0;
    let to = 0;
    const [slices, setSlices] = createSignal(0);
    const drawn = createMemo(() => {
        slices();
        const now = items();
        if (now !== known) {
            const kept = stretchIn(known, now, from, to);
            if (kept) [from, to] = kept;
            else if (follows) from = Math.max(0, now.length - FIRST);
            else to = Math.min(now.length, FIRST);
            if (follows) to = now.length;
            else from = 0;
            known = now;
        }
        return from === 0 && to === now.length ? now : now.slice(from, to);
    });
    const groupsOf = grouping();
    let grouped: { items: readonly string[]; from: number; to: number } = { items: [], from: 0, to: 0 };
    const groups = createMemo(() => {
        const ids = drawn();
        const hasOnlyGrown =
            grouped.items === known && grouped.from < grouped.to && from <= grouped.from && to >= grouped.to;
        const next = hasOnlyGrown
            ? groupsOf.grown(known.slice(from, grouped.from), known.slice(grouped.to, to))
            : groupsOf.next(ids);
        grouped = { items: known, from, to };
        return next;
    });
    const firstArticle = () => all.firstElementChild?.firstElementChild ?? null;
    const lastArticle = () => all.lastElementChild?.lastElementChild ?? null;
    const isWhole = createMemo(() => drawn().length === items().length);
    const drawMore = (count: number) => {
        if (follows) from = Math.max(0, from - count);
        else to = Math.min(known.length, to + count);
        setSlices((before) => before + 1);
    };

    let atEnd = follows;
    // As they were when the feed was last looked at while it was shown.
    let isShown = false;
    let top = 0;
    // `top` with it: the scroll that follows is told from one upwards by where the view was put, also before the
    // browser has said that it moved.
    const pin = () => {
        feed.scrollTop = feed.scrollHeight;
        top = feed.scrollTop;
    };
    const toEnd = () => {
        atEnd = true;
        pin();
    };
    const resized = () => {
        const wasShown = isShown;
        isShown = feed.clientHeight > 0;
        if (!isShown) return;
        if (atEnd) pin();
        // A browser forgets how far a box was scrolled while it isn't shown.
        else if (!wasShown && feed.scrollTop === 0 && top > 0) feed.scrollTop = top;
    };
    // The view leaves the end when the reader takes it up, by however little: growth under it leaves it where it is,
    // and what the browser does to keep the view in place keeps it as far from the end. It is back once it comes
    // within `END` of it going down.
    const scrolled = () => {
        if (!isShown || feed.clientHeight === 0) return;
        const now = feed.scrollTop;
        const short = feed.scrollHeight - now - feed.clientHeight;
        if (!follows) atEnd = false;
        // A part of a pixel short is as far as a scaled page gets.
        else if (short <= 1) atEnd = true;
        else if (now < top) atEnd = false;
        else if (short <= END) atEnd = true;
        top = now;
    };

    /** Draws `count` more articles with what is in view where it was. How long that took, in milliseconds. */
    const grow = (count: number): number => {
        const began = performance.now();
        // Articles put above those in view push them down. A browser that anchors its scrolling has taken that back
        // by the time the place is read again; where it hasn't (none does at the very top), it is taken back here.
        // Also at the end, which the view may be a little short of: going there would move it.
        const held = follows ? firstArticle() : null;
        const place = held?.getBoundingClientRect().top ?? 0;
        drawMore(count);
        flush();
        if (held) {
            const moved = held.getBoundingClientRect().top - place;
            if (moved !== 0) feed.scrollBy({ top: moved, behavior: 'instant' });
        }
        return performance.now() - began;
    };
    let step = FIRST;
    let isDrawing = false;
    let isGone = false;
    onCleanup(() => {
        isGone = true;
    });
    const afterFrame = (run: () => void) => {
        if (document.visibilityState === 'hidden') setTimeout(run, UNSEEN_MS);
        else requestAnimationFrame(() => setTimeout(run));
    };
    const slice = () => {
        if (isGone) return;
        if (untrack(isWhole)) {
            isDrawing = false;
            return;
        }
        const took = grow(step);
        step = Math.max(1, Math.min(MOST, Math.round((step * SLICE_MS) / Math.max(took, 1))));
        afterFrame(slice);
    };
    createEffect(isWhole, (whole) => {
        if (whole || isDrawing) return;
        isDrawing = true;
        afterFrame(slice);
    });
    createEffect(
        () => items().length > MEASURED,
        (isPast) => {
            if (isPast)
                console.warn(
                    `A feed draws ${untrack(items).length} articles whole; it is measured with ${MEASURED}. Memory and the time until all are drawn grow with each.`,
                );
        },
    );

    // The articles in reach (reach.ts): the one under a mouse and, in a feed that follows its end, the last one, whose
    // controls are what a reader uses next. The others rest: their buttons are drawn without what makes them widgets,
    // which is most of what an article costs. An article holding focus stays as it is.
    //
    // A button changes between the two as another element, so never under a press: a mouse is over an article before
    // it presses, a finger or a pen isn't, and neither is focus that a press brings.
    const reaches = new Map<string, (isIn: boolean) => void>();
    const resting = new Map<string, ReturnType<typeof setTimeout>>();
    let hovered: string | null = null;
    let focused: string | null = null;
    let last: string | null = null;
    const isHeld = (id: string) => id === hovered || id === focused || id === last;
    const wake = (id: string) => {
        clearTimeout(resting.get(id));
        resting.delete(id);
        reaches.get(id)?.(true);
    };
    const rest = (id: string | null) => {
        if (id === null || isHeld(id) || resting.has(id)) return;
        resting.set(
            id,
            setTimeout(() => {
                resting.delete(id);
                if (!isHeld(id)) reaches.get(id)?.(false);
            }, REST_MS),
        );
    };
    const hover = (id: string | null) => {
        if (id === hovered) return;
        const before = hovered;
        hovered = id;
        rest(before);
        if (id === null) return;
        // Focus on a button of the article goes on to the one in its place.
        const held = document.activeElement;
        const article = articles.get(id);
        const at =
            article?.contains(held) === true ? [...article.querySelectorAll('button')].indexOf(held as never) : -1;
        wake(id);
        if (at < 0) return;
        flush();
        if (held?.isConnected !== true) article!.querySelectorAll('button')[at]?.focus();
    };
    const focus = (id: string | null) => {
        const before = focused;
        focused = id;
        if (before !== id) rest(before);
        see(before, id);
    };
    // The articles whose controls can be seen (reach.ts): the one a pointer is on, a finger's until it is on another,
    // the one holding focus and the last. Told at once, where reach lingers.
    const seens = new Map<string, (isSeen: boolean) => void>();
    let over: string | null = null;
    const isSeen = (id: string) => id === over || id === focused || id === last;
    const see = (...ids: (string | null)[]) => {
        for (const id of ids) if (id !== null) seens.get(id)?.(isSeen(id));
    };
    const point = (id: string | null) => {
        const before = over;
        over = id;
        if (before !== id) see(before, id);
    };
    onCleanup(() => {
        for (const timer of resting.values()) clearTimeout(timer);
    });
    // Told once for an article: focus that goes on to a button come into reach is still in it.
    let told: string | null = null;
    const tell = (id: string | null) => {
        if (id === told) return;
        told = id;
        props.onFocused?.(id);
    };

    // The one article in the tab order.
    let active: HTMLElement | null = null;
    const activate = (article: HTMLElement | null) => {
        if (article === active) return;
        if (active) {
            active.tabIndex = -1;
            active.removeAttribute('data-active');
        }
        active = article;
        if (article) {
            article.tabIndex = 0;
            article.setAttribute('data-active', '');
        }
    };
    let start = untrack(() => props.start ?? null);
    // An article to scroll to once it is drawn.
    let wanted = start;
    const show = (id: string): boolean => {
        const article = articles.get(id);
        if (!article) return false;
        if (!isInView(article)) article.scrollIntoView({ block: 'center' });
        return true;
    };
    createEffect(
        () => props.reveal,
        (reveal) => {
            if (!reveal) return;
            if ('end' in reveal) {
                wanted = null;
                if (follows) toEnd();
                else feed.scrollTo({ top: feed.scrollHeight });
            } else wanted = show(reveal.id) ? null : reveal.id;
        },
        { defer: true },
    );

    // What the articles drawn say of their places, kept to those whose place changed.
    let placed: { items: readonly string[]; from: number; to: number } = { items: [], from: 0, to: 0 };
    createEffect(drawn, () => {
        const stays = untrack(() => props.stays) ?? null;
        if (stays !== null && known.at(-1) !== stays && known.includes(stays)) atEnd = false;
        const place = (at: number) => articles.get(known[at]!)?.setAttribute('aria-posinset', String(at + 1));
        if (placed.items === known) {
            for (let at = from; at < Math.min(to, placed.from); at++) place(at);
            for (let at = Math.max(from, placed.to); at < to; at++) place(at);
        } else
            for (let at = from; at < to; at++)
                if (at < placed.from || at >= placed.to || placed.items[at] !== known[at]) place(at);
        placed = { items: known, from, to };
        if (start !== null && articles.has(start)) {
            activate(articles.get(start)!);
            start = null;
        }
        if (active === null) activate((follows ? lastArticle() : firstArticle()) as HTMLElement | null);
        const end = follows && to === known.length ? (known[to - 1] ?? null) : null;
        if (end !== last) {
            const before = last;
            last = end;
            if (end !== null) wake(end);
            rest(before);
            see(before, end);
        }
        if (wanted !== null && show(wanted)) wanted = null;
    });

    createEffect(
        () => 0,
        () => {
            const sized = new ResizeObserver(resized);
            sized.observe(feed);
            sized.observe(all);
            feed.addEventListener('scroll', scrolled, { passive: true });
            if (follows) pin();
            const began = performance.now();
            while (
                !untrack(isWhole) &&
                feed.clientHeight > 0 &&
                feed.scrollHeight < 2 * feed.clientHeight &&
                performance.now() - began < OPEN_MS
            )
                grow(FIRST);
            if (follows) pin();
            isShown = feed.clientHeight > 0;
            return () => {
                sized.disconnect();
                feed.removeEventListener('scroll', scrolled);
            };
        },
    );

    const pressed = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
        const isMod = event.ctrlKey || event.metaKey;
        const isNext = event.key === 'PageDown';
        if (!isMod && (isNext || event.key === 'PageUp')) {
            const at = event.target.closest('[role=article]') ?? active;
            // Into the group beside its own from the last article of a group.
            const next = isNext
                ? (at?.nextElementSibling ?? at?.parentElement?.nextElementSibling?.firstElementChild)
                : (at?.previousElementSibling ?? at?.parentElement?.previousElementSibling?.lastElementChild);
            if (!(next instanceof HTMLElement)) return;
            next.focus();
            event.preventDefault();
        } else if (isMod && (event.key === 'End' || event.key === 'Home')) {
            if (focusBeside(feed, event.key === 'End')) event.preventDefault();
        }
    };

    const { drag, drop } = feedDrag(props, () => feed);
    const dropPart = (at: NonNullable<ReturnType<typeof drop>>) => {
        const article = articles.get(at.id);
        return (at.side === 'before' ? article?.firstElementChild : article?.lastElementChild) ?? null;
    };
    createEffect(drop, (at) => {
        const part = at === null ? null : dropPart(at);
        part?.setAttribute('data-drop', '');
        return () => part?.removeAttribute('data-drop');
    });

    return (
        <div
            data-kit="feed"
            data-whole=""
            data-follows={follows ? '' : undefined}
            ref={(element: HTMLElement) => (root = element)}
            onFocusIn={(event) => {
                const article = event.target.closest<HTMLElement>('[role=article]');
                const isOwn = article !== null && article.parentElement?.parentElement === all;
                if (isOwn) activate(article);
                tell(idOf(article));
                focus(isOwn ? idOf(article) : null);
            }}
            onFocusOut={(event) => {
                if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
                tell(null);
                focus(null);
            }}
            onPointerOver={(event) => {
                const article = event.target.closest<HTMLElement>('[role=article]');
                const id = article !== null && article.parentElement?.parentElement === all ? idOf(article) : null;
                point(id);
                if (event.pointerType === 'mouse') hover(id);
            }}
            onPointerOut={(event) => {
                if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
                hover(null);
                // What a finger was on stays as the browser has it, under the pointer until the next press.
                if (event.pointerType === 'mouse') point(null);
            }}
        >
            <div
                role="feed"
                tabindex="-1"
                aria-label={string(props.label)}
                aria-busy={isWhole() ? 'false' : 'true'}
                data-part="feed"
                ref={(element: HTMLElement) => (feed = element)}
                onKeyDown={pressed}
            >
                <div role="none" data-part="articles" ref={(element: HTMLElement) => (all = element)}>
                    <For each={groups()} keyed={(group) => group.key}>
                        {(group) => (
                            <div role="none" data-part="group">
                                <For each={group().ids}>
                                    {(id) => {
                                        const title = `${prefix}-${++titles}`;
                                        // Made only where articles can be dragged: a part that asks each article costs each one.
                                        const handle = canReorder ? (
                                            <Show when={props.reorder?.can(id)}>
                                                <span
                                                    data-part="drag"
                                                    aria-hidden="true"
                                                    onPointerDown={(event) => drag(id, event)}
                                                >
                                                    <Icon name="drag" />
                                                </span>
                                            </Show>
                                        ) : null;
                                        let article!: HTMLElement;
                                        if (hasCss)
                                            createEffect(
                                                () => props.cssAttributes?.(id) ?? NONE,
                                                (attributes) => {
                                                    for (const [name, value] of Object.entries(attributes))
                                                        article.setAttribute(name, value);
                                                    return () => {
                                                        for (const name of Object.keys(attributes))
                                                            article.removeAttribute(name);
                                                    };
                                                },
                                            );
                                        const [isInReach, setInReach] = createSignal(isHeld(id));
                                        reaches.set(id, setInReach);
                                        const [isSeenNow, setSeen] = createSignal(isSeen(id));
                                        seens.set(id, setSeen);
                                        onCleanup(() => {
                                            if (article === active) active = null;
                                            articles.delete(id);
                                            reaches.delete(id);
                                            seens.delete(id);
                                            clearTimeout(resting.get(id));
                                            resting.delete(id);
                                        });
                                        return (
                                            <div
                                                role="article"
                                                tabindex="-1"
                                                aria-labelledby={title}
                                                aria-setsize="-1"
                                                data-part="article"
                                                ref={(element: HTMLElement) => {
                                                    article = element;
                                                    articles.set(id, element);
                                                }}
                                            >
                                                <ReachProvider value={isInReach}>
                                                    <SeenProvider value={isSeenNow}>
                                                        <span id={title} data-part="heading" data-item={id}>
                                                            {handle}
                                                            {drawChild(props.title(id))}
                                                        </span>
                                                        <span data-part="body">{drawChild(props.article(id))}</span>
                                                    </SeenProvider>
                                                </ReachProvider>
                                            </div>
                                        );
                                    }}
                                </For>
                            </div>
                        )}
                    </For>
                </div>
            </div>
            <FeedMarks items={items()} marks={props.marks} />
        </div>
    );
}
