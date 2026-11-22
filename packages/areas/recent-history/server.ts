import { actions, VIEW } from './protocol.ts';
import type { Entry, ListView, Message, Of } from './protocol.ts';
import { defineArea } from '@st/server-ui';
import type { ViewContext } from '@st/server-ui';

// An entry as the store lists it: `group` names a group's places for `leaves`, null for where a chat is; `leaves` how many
// places the group has, the shown one among them.
export type Listed = Omit<Entry, 'others' | 'leaves'> & { group: string | null; leaves: number };

export type Ports = {
    // A page of entries, the latest activity first, after the page `before` named the `next` of. Null when `of` is
    // `chat` and the tab shows none.
    entries(
        context: ViewContext,
        of: Of,
        before: string | null,
        limit: number,
    ): Promise<{ entries: Listed[]; next: string | null } | null>;
    // A page of a group's places, the latest first, the shown one among them.
    leaves(
        context: ViewContext,
        group: string,
        before: string | null,
        limit: number,
    ): Promise<{ leaves: Message[]; next: string | null }>;
};

export const PAGE = 50;
export const LEAVES_PAGE = 50;

type OpenHistory = {
    root: string;
    of: Of;
    pages: number;
    // By entry id, the pages of its places read.
    expanded: Map<string, number>;
};

export function recentHistoryArea(ports: Ports) {
    const openHistories = new Map<string, OpenHistory>();

    const leavesOf = async (context: ViewContext, listed: Listed, pages: number): Promise<Entry['leaves']> => {
        if (listed.group === null) return null;
        const messages: Message[] = [];
        let before: string | null = null;
        for (let page = 0; page < pages; page++) {
            const leafPage = await ports.leaves(context, listed.group, before, LEAVES_PAGE);
            messages.push(...leafPage.leaves.filter((leaf) => leaf.nodeId !== listed.message.nodeId));
            before = leafPage.next;
            if (before === null) break;
        }
        return { messages, more: before !== null };
    };

    async function* readList(context: ViewContext): AsyncGenerator<ListView, void, undefined> {
        const openHistory = openHistories.get(context.session);
        if (!openHistory) {
            yield { of: null, entries: [], more: false, chatOpen: context.chat !== null };
            return;
        }
        const entries: Entry[] = [];
        let before: string | null = null;
        for (let page = 0; page < openHistory.pages; page++) {
            const entryPage = await ports.entries(context, openHistory.of, before, PAGE);
            if (entryPage === null) break;
            for (const listed of entryPage.entries) {
                const { group, leaves, ...rest } = listed;
                const pages = group === null ? undefined : openHistory.expanded.get(listed.id);
                entries.push({
                    ...rest,
                    others: Math.max(0, leaves - 1),
                    leaves: pages === undefined ? null : await leavesOf(context, listed, pages),
                });
            }
            before = entryPage.next;
            if (before === null) break;
            if (page + 1 < openHistory.pages)
                yield { of: openHistory.of, entries: [...entries], more: true, chatOpen: context.chat !== null };
        }
        yield { of: openHistory.of, entries, more: before !== null, chatOpen: context.chat !== null };
    }

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: readList },
        sessionClosed: (session) => void openHistories.delete(session),
        actions: {
            'recentHistory.open': async ({ user, session }, { of }) => {
                const before = openHistories.get(session);
                openHistories.set(session, {
                    root: user.directories.root,
                    of,
                    pages: 1,
                    expanded: before?.of === of ? before.expanded : new Map(),
                });
                return { changed: [VIEW], opensViews: [VIEW] };
            },
            'recentHistory.more': async ({ session }) => {
                const openHistory = openHistories.get(session);
                if (!openHistory) return { rejected: 'Recent history is not open.', changed: [VIEW] };
                openHistory.pages++;
                return { changed: [VIEW] };
            },
            'recentHistory.expand': async ({ session }, { id, open }) => {
                const openHistory = openHistories.get(session);
                if (!openHistory) return { rejected: 'Recent history is not open.', changed: [VIEW] };
                if (open) openHistory.expanded.set(id, openHistory.expanded.get(id) ?? 1);
                else openHistory.expanded.delete(id);
                return { changed: [VIEW] };
            },
            'recentHistory.moreLeaves': async ({ session }, { id }) => {
                const openHistory = openHistories.get(session);
                const pages = openHistory?.expanded.get(id);
                if (!openHistory || pages === undefined)
                    return { rejected: 'That group is not expanded.', changed: [VIEW] };
                openHistory.expanded.set(id, pages + 1);
                return { changed: [VIEW] };
            },
            'recentHistory.close': async ({ session }) => {
                openHistories.delete(session);
                return { changed: [VIEW] };
            },
        },
    });

    return {
        area,
        showing: (root: string): boolean =>
            [...openHistories.values()].some((openHistory) => openHistory.root === root),
    };
}
