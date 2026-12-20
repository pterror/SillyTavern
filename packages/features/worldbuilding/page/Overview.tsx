import { For, Show, createEffect, createMemo, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { OverviewCell, OverviewView } from '../protocol.ts';
import { Cell } from './Cards.tsx';
import type { CardActions } from './Cards.tsx';

import { SCREENS_AHEAD } from './layout.ts';

// Concatenates pages from the first, stopping at the first page not yet received.
export function renderedEntries(view: OverviewView): OverviewCell[] {
    const all: OverviewCell[] = [];
    for (let at = 0; at < view.pageCount; at++) {
        const page = view.pages[at];
        if (!page) break;
        all.push(...page.entries);
    }
    return all;
}

const entryOf = (cell: OverviewCell) => (cell.cell === 'entry' ? cell.entry : undefined);
const nameOf = (cell: OverviewCell) => (cell.cell === 'entry' ? cell.label.text : undefined);

// Every top-level entry read is drawn and kept. While fewer than SCREENS_AHEAD screens of entries lie below the
// viewport, requests enough to fill that many screens, estimated from what is drawn; otherwise waits for scrolling.
export function TopLevel(props: {
    view: OverviewView;
    pane: HTMLElement;
    actions: CardActions;
    onMore: (to: number) => void;
    // Renders each top-level entry (with its region) instead of its card, in a single column.
    rows?: (cell: OverviewCell) => JSX.Element;
}) {
    const entries = createMemo(() => renderedEntries(props.view));
    const allIn = () => {
        for (let at = 0; at < props.view.pageCount; at++) if (!props.view.pages[at]) return false;
        return true;
    };
    const hasMore = () => allIn() && entries().length < props.view.topLevelCount;
    let list: HTMLDivElement | undefined;
    // The last request's target and the drawn count at the time; a lower drawn count or another overview re-requests.
    let lastRequest = { to: 0, renderedCount: 0 };
    const askIfNear = () => {
        if (!list || !hasMore()) return;
        const screen = props.pane.clientHeight;
        const renderedCount = entries().length;
        if (renderedCount < lastRequest.renderedCount) lastRequest = { to: 0, renderedCount: 0 };
        const tall = list.getBoundingClientRect();
        const below = tall.bottom - props.pane.getBoundingClientRect().bottom;
        if (below > SCREENS_AHEAD * screen || tall.height === 0) return;
        const perScreen = Math.max(1, Math.ceil((renderedCount * screen) / tall.height));
        const to = renderedCount + SCREENS_AHEAD * perScreen;
        if (to <= lastRequest.to) return;
        lastRequest = { to, renderedCount };
        props.onMore(to);
    };
    onSettled(() => {
        props.pane.addEventListener('scroll', askIfNear, { passive: true });
        return () => {
            props.pane.removeEventListener('scroll', askIfNear);
        };
    });
    createEffect(
        () => [props.view.book, props.view.groupBy, props.view.pageSize],
        () => {
            lastRequest = { to: 0, renderedCount: 0 };
        },
    );
    createEffect(
        () => [entries().length, props.view.topLevelCount],
        () => {
            requestAnimationFrame(askIfNear);
        },
    );

    return (
        <>
            <div class={props.rows ? 'wb-trs' : 'wb-grid wb-top'} ref={(element) => (list = element)}>
                <For keyed={false} each={entries()}>
                    {(cell, rank) => (
                        <Show
                            when={props.rows}
                            fallback={
                                <div
                                    class={['wb-top-cell', { 'wb-wide': cell().region.length > 0 }]}
                                    data-rank={rank}
                                    data-entry={entryOf(cell())}
                                    data-name={nameOf(cell())}
                                >
                                    <Cell cell={cell()} region={null} actions={props.actions} />
                                </div>
                            }
                        >
                            {(draw) => (
                                <div
                                    class="wb-top-row"
                                    data-rank={rank}
                                    data-entry={entryOf(cell())}
                                    data-name={nameOf(cell())}
                                >
                                    {draw()(cell())}
                                </div>
                            )}
                        </Show>
                    )}
                </For>
            </div>
        </>
    );
}
