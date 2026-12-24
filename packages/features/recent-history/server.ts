import { actions, FOUND_VIEW, KINDS, OF, VIEW } from './protocol.ts';
import type { Entry, FoundView, Kind, Leaves, ListView, Message, Named, Of, Pinned } from './protocol.ts';
import * as v from 'valibot';
import { defineFeature, entity, sessionState } from '@st/server-ui';
import type { User, ViewContext } from '@st/server-ui';
import type { ChatOwner } from '@st/protocol';
import type { Data } from '@st/protocol/text';

// `group`: id to page the group's line ends via `Ports.leaves`; null for a chat's current position. `leaves`: number of
// line ends in the group, including the shown one.
export type Listed = Omit<Entry, 'others'> & { group: string | null; leaves: number };

export type Ports = {
    // One page of entries, latest activity first; `before` is the previous page's `next`. null when `of` is `chat` and
    // the tab shows no chat.
    entries(
        context: ViewContext,
        of: Of,
        before: string | null,
        limit: number,
    ): Promise<{ entries: Listed[]; next: string | null } | null>;
    // One page of a group's line ends, latest first, including the shown one.
    leaves(
        context: ViewContext,
        group: string,
        before: string | null,
        limit: number,
    ): Promise<{ leaves: Message[]; next: string | null }>;
    // The account's pinned messages, most recently pinned first; pins to deleted messages are omitted.
    pinned(context: ViewContext): Promise<Pinned[]>;
    pin(context: ViewContext, chat: ChatOwner, nodeId: string, pinned: boolean): Promise<void>;
    // Returns a refusal reason, or null on success.
    rename(context: ViewContext, chat: ChatOwner, nodeId: string, name: string): Promise<string | null>;
    deleteLine(context: ViewContext, chat: ChatOwner, nodeId: string): Promise<string | null>;
    // Characters or groups matching `query`, best match first.
    find(user: User, kind: Kind, query: string, limit: number): Promise<Named[]>;
};

export const PAGE = 50;
export const LEAVES_PAGE = 50;
export const FOUND = 20;

// Preview length in characters; more than a row's clamped lines can show in a wide layout.
export const PREVIEW = 600;

// Truncates `text` to PREVIEW characters at a word boundary, appending an ellipsis if cut.
export function previewOf(text: Data): Data {
    if (text.length <= PREVIEW) return text;
    const end = /[\uD800-\uDBFF]/.test(text.charAt(PREVIEW - 1)) ? PREVIEW - 1 : PREVIEW;
    const head = text.slice(0, end);
    const space = head.search(/\s\S*$/);
    return `${(space > end / 2 ? head.slice(0, space) : head).trimEnd()}…` as Data;
}

const previewed = <T extends { message: Message }>(each: T): T => ({
    ...each,
    message: { ...each.message, text: previewOf(each.message.text) },
});

const pageCount = v.pipe(v.number(), v.integer(), v.minValue(1));

// `of` null: no choice yet (see `ListView.of`). `expanded`: pages of line ends loaded, by entry id. `finding`: the
// new-chat picker's query; null while closed.
const tabState = v.object({
    of: v.nullable(v.picklist(OF)),
    pages: pageCount,
    expanded: v.record(v.string(), pageCount),
    finding: v.nullable(v.object({ query: v.string() })),
});

type History = v.InferOutput<typeof tabState>;

const fresh = (of: Of | null): History => ({ of, pages: 1, expanded: {}, finding: null });

// A page acting on a chat tab has `actsFor` set to that tab's session. The window's own session (an empty tab's
// launcher) and pages acting on no chat tab act for themselves and have no chat.
const boundIn = (context: ViewContext): boolean => context.actsFor !== context.session;

const ofIn = (history: History, context: ViewContext): Of =>
    boundIn(context) ? (history.of ?? (context.chat !== null ? 'chat' : 'all')) : 'all';

export function recentHistoryFeature(ports: Ports) {
    const histories = sessionState('recentHistory', tabState);
    const historyOf = ({ session }: ViewContext): History => histories.get(session) ?? fresh(null);
    const change = (context: ViewContext, edit: (history: History) => History) => {
        histories.set(context.session, edit(historyOf(context)));
    };

    // Entries and pins are entities, so the window holds each once and updates send only changed ones.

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
        const history = historyOf(context);
        const chatOpen = context.chat !== null;
        const of = ofIn(history, context);
        const pinned = (of === 'all' ? await ports.pinned(context) : []).map((each) =>
            entity(`recentHistory.pinned:${each.message.nodeId}`, previewed(each)),
        );
        const pinnedIds = new Set(pinned.map((each) => each.message.nodeId));
        const entries: Entry[] = [];
        const leaves: Record<string, Leaves> = {};
        let before: string | null = null;
        for (let page = 0; page < history.pages; page++) {
            const entryPage = await ports.entries(context, of, before, PAGE);
            if (entryPage === null) break;
            for (const listed of entryPage.entries) {
                if (pinnedIds.has(listed.message.nodeId)) continue;
                const { group, leaves: count, ...rest } = listed;
                entries.push(
                    entity(`recentHistory.entry:${listed.id}`, previewed({ ...rest, others: Math.max(0, count - 1) })),
                );
                const pages = group === null ? undefined : history.expanded[listed.id];
                if (pages !== undefined) leaves[listed.id] = await leavesOf(context, listed, pages);
            }
            before = entryPage.next;
            if (before === null) break;
        }
        return { of, pinned, entries, leaves, more: before !== null, bound: boundIn(context), chatOpen };
    };

    const readFound = async (context: ViewContext): Promise<FoundView> => {
        const find = historyOf(context).finding;
        if (!find) return null;
        const found = await Promise.all(KINDS.map((kind) => ports.find(context.user, kind, find.query, FOUND)));
        return { query: find.query, chats: found.flat() };
    };

    // Store writes mark the list via `storeChanged`, so `changed` is empty; `own` pushes the list before the answer.
    const wrote = { changed: [], own: [VIEW] };
    const done = (rejected: string | null) => (rejected === null ? wrote : { rejected });

    const feature = defineFeature({
        schemas: actions,
        saves: { 'recentHistory.takePins': 'steps' },
        views: { [VIEW]: readList, [FOUND_VIEW]: readFound },
        state: histories,
        actions: {
            'recentHistory.open': async (context, { of }) => {
                if (of === 'chat' && !boundIn(context))
                    return { rejected: 'This tab acts on no chat.', changed: [VIEW] };
                change(context, (before) =>
                    ofIn(before, context) === of
                        ? { ...before, of, pages: 1 }
                        : { ...fresh(of), finding: before.finding },
                );
                return { changed: [VIEW], opensViews: [VIEW] };
            },
            'recentHistory.more': async (context) => {
                change(context, (history) => ({ ...history, pages: history.pages + 1 }));
                return { changed: [VIEW] };
            },
            'recentHistory.expand': async (context, { id, open }) => {
                change(context, (history) => {
                    const { [id]: pages, ...expanded } = history.expanded;
                    return { ...history, expanded: open ? { ...expanded, [id]: pages ?? 1 } : expanded };
                });
                return { changed: [VIEW] };
            },
            'recentHistory.moreLeaves': async (context, { id }) => {
                const pages = historyOf(context).expanded[id];
                if (pages === undefined) return { rejected: 'That group is not expanded.', changed: [VIEW] };
                change(context, (history) => ({ ...history, expanded: { ...history.expanded, [id]: pages + 1 } }));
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
            'recentHistory.find': async (context, { query }) => {
                change(context, (history) => ({ ...history, finding: query === null ? null : { query } }));
                if (query === null) return { changed: [FOUND_VIEW] };
                return { changed: [FOUND_VIEW], opensViews: [FOUND_VIEW] };
            },
        },
    });

    return { feature };
}
