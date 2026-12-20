import { For, createMemo, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { drawChild } from './view.ts';
import type { DeckProps } from './api.ts';

/**
 * One of several views at a time: each is drawn the first time it is shown and kept, hidden, while another is, so it
 * keeps its state. A view goes once its id leaves `views`; `view` is called once per id, untracked.
 */
export function Deck(props: DeckProps): JSX.Element {
    let seen: readonly string[] = [];
    const drawn = createMemo(() => {
        const shown = props.shown;
        if (shown !== null && !seen.includes(shown)) seen = [...seen, shown];
        seen = seen.filter((id) => props.views.includes(id));
        return seen;
    });
    return (
        <For each={drawn()}>
            {(id) => (
                <div data-kit="deck-view" hidden={id !== props.shown}>
                    {untrack(() => drawChild(props.view(id)))}
                </div>
            )}
        </For>
    );
}
