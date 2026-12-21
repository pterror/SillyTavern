import { createMemo, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Feed as InteractFeed } from '@pterror/interact-solid/2/feed';
import { useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { FeedProps } from './api.ts';

// How many articles interact reads at least per page; the articles are in memory, so the feed reads them all at
// once, and windowing still draws only those near the view.
const PAGE = 10;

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
    return (
        <div data-kit="feed">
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
                    active: untrack(() => props.start ?? null),
                    item: (id: string | number, collection: string) =>
                        collection === 'titles' ? (
                            <span data-part="heading">{drawChild(props.title(String(id)))}</span>
                        ) : (
                            <span data-part="body">{drawChild(props.article(String(id)))}</span>
                        ),
                }}
            />
        </div>
    );
}
