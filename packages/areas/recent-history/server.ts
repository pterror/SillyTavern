import { actions, FOUND_VIEW, VIEW } from './protocol.ts';
import type { Chat, Entry, FoundView, Kind, Leaves, ListView, Message, Of, Pinned } from './protocol.ts';
import { defineArea, entity } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { ChatOwner } from '@st/protocol';

// An entry as the store lists it: `group` names a group's places for `leaves`, null for where a chat is; `leaves` how many
// places the group has, the shown one among them.
export type Listed = Omit<Entry, 'others'> & { group: string | null; leaves: number };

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
    // The account's pinned messages, the latest pinned first; one no longer stored is left out.
    pinned(context: ViewContext): Promise<Pinned[]>;
    pin(context: ViewContext, chat: ChatOwner, nodeId: string, pinned: boolean): Promise<void>;
    // Why it wasn't done, or null.
    rename(context: ViewContext, chat: ChatOwner, nodeId: string, name: string): Promise<string | null>;
    deleteLine(context: ViewContext, chat: ChatOwner, nodeId: string): Promise<string | null>;
    // The characters or groups whose name matches `query`, the best match first.
    find(user: User, kind: Kind, query: string, limit: number): Promise<Chat[]>;
};

export const PAGE = 50;
export const LEAVES_PAGE = 50;
export const FOUND = 20;

// The characters of a message a row shows: more than its clamped lines hold across a wide layout.
export const PREVIEW = 600;

// `text` cut to PREVIEW characters at a word boundary, with an ellipsis where it was cut.
export function previewOf(text: string): string {
    if (text.length <= PREVIEW) return text;
    const end = /[\uD800-\uDBFF]/.test(text.charAt(PREVIEW - 1)) ? PREVIEW - 1 : PREVIEW;
    const head = text.slice(0, end);
    const space = head.search(/\s\S*$/);
    return `${(space > end / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

const previewed = <T extends { message: Message }>(each: T): T => ({
    ...each,
    message: { ...each.message, text: previewOf(each.message.text) },
});

type OpenHistory = {
    of: Of;
    pages: number;
    // By entry id, the pages of its places read.
    expanded: Map<string, number>;
};

export function recentHistoryArea(ports: Ports) {
    const openHistories = new Map<string, OpenHistory>();
    const finding = new Map<string, { kind: Kind; query: string }>();

    // An entry and a pin are entities: the window holds each once, and a change sends only what changed.

    const leavesOf = async (context: ViewContext, listed: Listed, pages: number): Promise<Leaves> => {
        const messages: Message[] = [];
        let before: string | null = null;
        for (let page = 0; page < pages; page++) {
            const leafPage = await ports.leaves(context, listed.group!, before, LEAVES_PAGE);
            for (const leaf of leafPage.leaves)
                if (leaf.nodeId !== listed.message.nodeId) messages.push({ ...leaf, text: previewOf(leaf.text) });
            before = leafPage.next;
            if (before === null) break;
        }
        return { messages, more: before !== null };
    };

    const readList = async (context: ViewContext): Promise<ListView> => {
        const openHistory = openHistories.get(context.session);
        const chatOpen = context.chat !== null;
        if (!openHistory) return { of: null, pinned: [], entries: [], leaves: {}, more: false, chatOpen };
        const { of } = openHistory;
        const pinned = (of === 'all' ? await ports.pinned(context) : []).map((each) =>
            entity(`recentHistory.pinned:${each.message.nodeId}`, previewed(each)),
        );
        const pinnedIds = new Set(pinned.map((each) => each.message.nodeId));
        const entries: Entry[] = [];
        const leaves: Record<string, Leaves> = {};
        let before: string | null = null;
        for (let page = 0; page < openHistory.pages; page++) {
            const entryPage = await ports.entries(context, of, before, PAGE);
            if (entryPage === null) break;
            for (const listed of entryPage.entries) {
                if (pinnedIds.has(listed.message.nodeId)) continue;
                const { group, leaves: count, ...rest } = listed;
                entries.push(
                    entity(`recentHistory.entry:${listed.id}`, previewed({ ...rest, others: Math.max(0, count - 1) })),
                );
                const pages = group === null ? undefined : openHistory.expanded.get(listed.id);
                if (pages !== undefined) leaves[listed.id] = await leavesOf(context, listed, pages);
            }
            before = entryPage.next;
            if (before === null) break;
        }
        return { of, pinned, entries, leaves, more: before !== null, chatOpen };
    };

    const readFound = async (context: ViewContext): Promise<FoundView> => {
        const find = finding.get(context.session);
        if (!find) return null;
        return { ...find, chats: await ports.find(context.user, find.kind, find.query, FOUND) };
    };

    // A write to the store marks the list by itself; the list shows it before the answer.
    const wrote = { changed: [], own: [VIEW] };
    const done = (rejected: string | null) => (rejected === null ? wrote : { rejected });

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: readList, [FOUND_VIEW]: readFound },
        sessionClosed: (session) => {
            openHistories.delete(session);
            finding.delete(session);
        },
        actions: {
            'recentHistory.open': async ({ session }, { of }) => {
                const before = openHistories.get(session);
                openHistories.set(session, {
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
            'recentHistory.pin': async (context, { chat, nodeId, pinned }) => {
                await ports.pin(context, chat, nodeId, pinned);
                return wrote;
            },
            'recentHistory.rename': async (context, { chat, nodeId, name }) =>
                done(await ports.rename(context, chat, nodeId, name)),
            'recentHistory.delete': async (context, { chat, nodeId }) =>
                done(await ports.deleteLine(context, chat, nodeId)),
            'recentHistory.takePins': async (context, { pins }) => {
                for (const { chat, nodeId } of pins) await ports.pin(context, chat, nodeId, true);
                return wrote;
            },
            'recentHistory.find': async ({ session }, { kind, query }) => {
                if (kind === null) {
                    finding.delete(session);
                    return { changed: [FOUND_VIEW] };
                }
                finding.set(session, { kind, query });
                return { changed: [FOUND_VIEW], opensViews: [FOUND_VIEW] };
            },
        },
    });

    return { area };
}
