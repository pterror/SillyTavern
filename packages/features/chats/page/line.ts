import type { AppClient } from '@st/page/app';
import { BOX_VIEW, CHANGES_VIEW, EDITS_VIEW } from '../protocol.ts';
import type { About, BoxView, Change, ChangesView, EditsView } from '../protocol.ts';
import { chatMessages } from './messages.ts';

/**
 * The history the tab is in: undefined until it is known, null for none. Read from the smallest view, as the messages'
 * is opened only once the server knows what the device has of them.
 */
export function shownHistory(client: AppClient): string | null | undefined {
    const box = client.view<BoxView>(BOX_VIEW)();
    return box === undefined ? undefined : (box?.history ?? null);
}

const NONE: readonly Change[] = [];

/** The line of `history` the tab is at, with the unfinished edits of its messages and what its states change. */
export function chatLine(client: AppClient, history: string) {
    const editsView = client.view<EditsView>(EDITS_VIEW);
    const editsHere = () => {
        const edits = editsView();
        return edits != null && edits.history === history ? edits : null;
    };
    const changesView = client.view<ChangesView>(CHANGES_VIEW);
    return {
        ...chatMessages(client, history),
        /** The unfinished edit under an `editKey`. */
        edit: (key: string): string | undefined => editsHere()?.edits[key],
        /** The newest of this tab's own writes that it has. */
        editIncludes: (key: string): string | undefined => editsHere()?.includes[key],
        /** Those of each key in the line's order; null until they are known. */
        changes: (): readonly Change[] | null => {
            const view = changesView();
            if (view === undefined) return null;
            return view?.history === history ? view.changes : NONE;
        },
        /** What a held key is about, if it is about a thing in the library. */
        about: (key: string): About | undefined => changesView()?.about[key],
    };
}

export type ChatLine = ReturnType<typeof chatLine>;
