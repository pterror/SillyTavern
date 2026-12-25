/** @jsxImportSource @st/kit */
import { Button, For, Note, Row, Show } from '@st/kit';
import type { View } from '@st/kit';
import { createEffect, onCleanup } from 'solid-js';
import { text } from '@st/protocol/text';
import type { AppClient } from '@st/page/app';
import { BROUGHT_VIEW } from '../protocol.ts';
import type { BroughtView } from '../protocol.ts';

/** `messages`: those selected, in order; `replies`: the replies whose entries may be theirs. */
export type Selected = { messages: readonly string[]; replies: readonly string[] };

/** The lorebook entries the selected messages brought up. */
export function Brought(props: {
    client: AppClient;
    selected: Selected;
    openEntryAt: (book: string, entry: string) => void;
}): View {
    const view = props.client.view<BroughtView>(BROUGHT_VIEW);
    createEffect(
        () => JSON.stringify(props.selected),
        (selected) => void props.client.send('activations.select', JSON.parse(selected)),
    );
    onCleanup(() => void props.client.send('activations.select', { messages: [], replies: [] }));
    return (
        <Row>
            <Show when={view()?.entries.length} fallback={<Note text={text`No lorebook entries.`} />}>
                <Note text={text`Lorebook entries:`} />
                <For each={view()!.entries}>
                    {(entry) => (
                        <Button
                            label={text`${entry.label.text}`}
                            look={entry.label.thing ?? undefined}
                            disabled={entry.open === null}
                            onPress={() => {
                                if (entry.open) props.openEntryAt(entry.open.book, entry.open.entry);
                            }}
                        />
                    )}
                </For>
            </Show>
        </Row>
    );
}
