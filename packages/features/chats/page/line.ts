import { createEffect, createMemo, onCleanup, untrack } from 'solid-js';
import type { AppClient } from '@st/page/app';
import { EDITS_VIEW, LINE_VIEW } from '../protocol.ts';
import type { Draft, EditsView, LineView, Message, Speaker } from '../protocol.ts';

/** The unsent text of the end the tab is at. `includes`: the newest of this tab's own writes it has. */
export type Unsent = { history: string; owner: Draft['owner']; text: string; includes: string | null };

// How many parts of the line are asked for at once at most. Each answer has all parts so far, and the server answers
// parts asked for together with one, so asking for twice as many each time sends the line about twice in all.
const MOST_PARTS = 64;

/** The history the tab is in: undefined until it is loaded, null for none. */
export function shownHistory(client: AppClient): string | null | undefined {
    const line = client.view<LineView>(LINE_VIEW)();
    return line === undefined ? undefined : (line?.history ?? null);
}

/**
 * The chat `history` at the tab's point, as the server has it. The only module that reads the views of @st/chats: the
 * others get what they show from here.
 */
export function chatLine(client: AppClient, history: string) {
    const view = client.view<LineView>(LINE_VIEW);
    const editsView = client.view<EditsView>(EDITS_VIEW);
    const now = () => {
        const line = view();
        return line != null && line.history === history ? line : null;
    };

    let alive = true;
    onCleanup(() => {
        alive = false;
    });
    let isLoading = false;
    const load = async () => {
        isLoading = true;
        const isMore = () => alive && untrack(now)?.more === true;
        for (let parts = 1; isMore(); parts = Math.min(parts * 2, MOST_PARTS)) {
            const answers = await Promise.all(Array.from({ length: parts }, () => client.send('chats.more', {})));
            if (answers.some((answer) => !answer.ok)) break;
        }
        isLoading = false;
    };
    createEffect(
        () => now()?.more === true,
        (isMore) => {
            if (isMore && !isLoading) void load();
        },
    );

    /** The messages loaded, the first of the line first. */
    const messages = createMemo((): readonly Message[] => [...(now()?.messages ?? [])].reverse());
    const editsHere = () => {
        const edits = editsView();
        return edits != null && edits.history === history ? edits : null;
    };

    return {
        history,
        isLoaded: () => now() !== null,
        /** The message the line ends at; null at a start, where only a greeting can be shown. */
        at: () => now()?.at ?? null,
        messages,
        /** Whether the messages go up to the start. */
        isWhole: () => now()?.more === false,
        present: () => now()?.present ?? [],
        speaker: (id: string): Speaker | undefined => now()?.speakers[id],
        macros: () => now()?.macros ?? [],
        draftMacros: () => now()?.draft?.macros ?? null,
        unsent: (): Unsent | null => {
            const line = now();
            if (line === null || line.draft === null) return null;
            const { owner, text } = line.draft;
            return {
                history: line.history,
                owner: JSON.parse(JSON.stringify(owner)) as Draft['owner'],
                text,
                includes: editsHere()?.box ?? null,
            };
        },
        /** The unfinished edit of a message. */
        edit: (message: string): string | undefined => editsHere()?.edits[message],
        /** The newest of this tab's own writes that the message's unfinished edit has. */
        editIncludes: (message: string): string | undefined => editsHere()?.includes[message],
    };
}

export type ChatLine = ReturnType<typeof chatLine>;
