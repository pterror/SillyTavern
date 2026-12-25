import type { AppClient } from '@st/page/app';
import { BOX_VIEW, EDITS_VIEW } from '../protocol.ts';
import type { BoxView, Draft, EditsView } from '../protocol.ts';
import { chatMessages } from './messages.ts';

/** The unsent text of the end the tab is at. `includes`: the newest of this tab's own writes that it has. */
export type Unsent = { history: string; owner: Draft['owner']; text: string; includes: string | null };

/**
 * The history the tab is in: undefined until it is known, null for none. Read from the smallest view, as the messages'
 * is opened only once the server knows what the device has of them.
 */
export function shownHistory(client: AppClient): string | null | undefined {
    const box = client.view<BoxView>(BOX_VIEW)();
    return box === undefined ? undefined : (box?.history ?? null);
}

/** The chat `history` at the tab's point, with the unfinished edits of its messages. */
export function chatLine(client: AppClient, history: string) {
    const editsView = client.view<EditsView>(EDITS_VIEW);
    const editsHere = () => {
        const edits = editsView();
        return edits != null && edits.history === history ? edits : null;
    };
    return {
        ...chatMessages(client, history),
        /** The unfinished edit of a message. */
        edit: (message: string): string | undefined => editsHere()?.edits[message],
        /** The newest of this tab's own writes that the message's unfinished edit has. */
        editIncludes: (message: string): string | undefined => editsHere()?.includes[message],
    };
}

export type ChatLine = ReturnType<typeof chatLine>;
