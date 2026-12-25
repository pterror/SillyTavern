import { actions, BOX_VIEW, EDITS_VIEW, LINE_VIEW, MESSAGES_VIEW, queries } from './protocol.ts';
import type {
    Actions,
    ChatOf,
    BoxView,
    Draft,
    EditsView,
    Held,
    Info,
    Lines,
    LineView,
    Message,
    Messages,
    Part,
    Present,
    Queries,
    Who,
} from './protocol.ts';
import * as v from 'valibot';
import { defineFeature, sessionState } from '@st/server-ui';
import type { ActionResult, QueryContext, ViewContext } from '@st/server-ui';
import type { WriteOutcome } from '@st/protocol/documents';

type Near = Messages & { near: ({ before: Message[] | null; after: Message[] | null } | null)[] };

// A null answer: there is no such chat, or no such point in it.
export type Reads = {
    // The last `limit` messages of the tab's line.
    line(context: ViewContext, limit: number): Promise<LineView>;
    // The tab's line, each part with more of it above the one before. `before`: the part the page has now, which none
    // has less than.
    messages(context: ViewContext, before: unknown): AsyncIterable<unknown>;
    // The unsent text at the end of the tab's line.
    box(context: ViewContext): Promise<(Draft & { history: string }) | null>;
    // The unfinished edits of messages in the tab's history, by message.
    edits(context: ViewContext): Promise<Record<string, string>>;
    read(context: QueryContext, asked: Queries['messages.read']): Promise<Part | null>;
    near(context: QueryContext, asked: Queries['messages.near']): Promise<Near | null>;
    held(context: QueryContext, asked: Queries['chats.held']): Promise<Held[] | null>;
    present(context: QueryContext, asked: Queries['chats.present']): Promise<Present[] | null>;
    who(context: QueryContext, asked: Queries['chats.who']): Promise<Who[] | null>;
    of(context: QueryContext, asked: Queries['chats.of']): Promise<{ chats: ChatOf[]; next: string | null }>;
    // Without those that are gone.
    info(context: QueryContext, asked: Queries['chats.info']): Promise<Record<string, Info>>;
    lines(context: QueryContext, asked: Queries['chats.lines']): Promise<Lines | null>;
};

// `refused`: said to the user. Otherwise what the action answers with, if anything.
export type Written = { refused: string } | { outcome?: unknown };

type WriteOf<T> = T extends `${string}.${infer Name}` ? Name : never;
export type Changes = {
    [
        T in Exclude<
            keyof Actions,
            'chats.more'
        > as `${T extends `messages.${string}` ? 'message' : 'chat'}${Capitalize<WriteOf<T>>}`
    ]: (context: ViewContext, payload: Actions[T]) => Promise<Written>;
};

export type Ports = Reads & Changes;

export const PART = 30;

// While the tab is in that chat: how much of the line it shows, and `EditsView`'s `includes` and `box`.
const shownPart = v.object({
    history: v.string(),
    parts: v.pipe(v.number(), v.integer(), v.minValue(1)),
    includes: v.optional(v.record(v.string(), v.string()), {}),
    box: v.optional(v.nullable(v.string()), null),
});

export function chatsFeature(ports: Ports) {
    const state = sessionState<v.InferOutput<typeof shownPart>>('chats', shownPart);
    const shownIn = (session: string, history: string | undefined) => {
        const shown = state.get(session);
        return shown && shown.history === history ? shown : { parts: 1, includes: {}, box: null };
    };
    const partsOf = (context: ViewContext) => shownIn(context.session, context.chat?.tree).parts;
    const answered = (written: Written): ActionResult =>
        'refused' in written
            ? { rejected: written.refused }
            : {
                  changed: [],
                  own: [LINE_VIEW, MESSAGES_VIEW, BOX_VIEW],
                  ...('outcome' in written ? { outcome: written.outcome } : {}),
              };
    const write =
        <P>(run: (context: ViewContext, payload: P) => Promise<Written>) =>
        async (context: ViewContext, payload: P) =>
            answered(await run(context, payload));
    const edits = async (context: ViewContext): Promise<EditsView> => {
        if (!context.chat) return null;
        const history = context.chat.tree;
        const { includes, box } = shownIn(context.session, history);
        return { history, edits: await ports.edits(context), includes, box };
    };
    const box = async (context: ViewContext): Promise<BoxView> => {
        const draft = await ports.box(context);
        return draft && { ...draft, includes: shownIn(context.session, draft.history).box };
    };
    const editsWrite =
        <P>(run: (context: ViewContext, payload: P) => Promise<Written>) =>
        async (context: ViewContext, payload: P): Promise<ActionResult> => {
            const result = await write(run)(context, payload);
            return 'rejected' in result
                ? { ...result, changed: [EDITS_VIEW, BOX_VIEW] }
                : { ...result, own: [LINE_VIEW, MESSAGES_VIEW, BOX_VIEW, EDITS_VIEW] };
        };
    // Notes a write of the tab's text, so its editor can tell what the view's text has of its own.
    const noteWrite = (context: ViewContext, history: string, of: { message: string } | null, change: string) => {
        if (context.chat?.tree !== history) return;
        const now = shownIn(context.session, history);
        state.set(context.session, {
            ...now,
            history,
            ...(of === null ? { box: change } : { includes: { ...now.includes, [of.message]: change } }),
        });
    };

    return defineFeature({
        schemas: actions,
        views: {
            [LINE_VIEW]: (context) => ports.line(context, partsOf(context) * PART),
            [MESSAGES_VIEW]: (context, before) => ports.messages(context, before),
            [BOX_VIEW]: box,
            [EDITS_VIEW]: edits,
        },
        followChat: [LINE_VIEW, MESSAGES_VIEW, BOX_VIEW, EDITS_VIEW],
        state,
        querySchemas: queries,
        queries: {
            'messages.read': ports.read,
            'messages.near': ports.near,
            'chats.held': ports.held,
            'chats.present': ports.present,
            'chats.who': ports.who,
            'chats.of': ports.of,
            'chats.info': ports.info,
            'chats.lines': ports.lines,
        },
        saves: {
            'chats.draft': 'steps',
            'messages.draftEdit': 'steps',
            'messages.finishEdit': 'steps',
            'messages.dropEdit': 'steps',
        },
        actions: {
            'chats.more': async (context) => {
                if (!context.chat) return { rejected: 'Open a chat first.' };
                const history = context.chat.tree;
                const now = shownIn(context.session, history);
                state.set(context.session, { ...now, history, parts: now.parts + 1 });
                return { changed: [LINE_VIEW] };
            },
            'chats.start': write(ports.chatStart),
            'chats.open': write(ports.chatOpen),
            'chats.hold': write(ports.chatHold),
            'chats.join': write(ports.chatJoin),
            'chats.leave': write(ports.chatLeave),
            'chats.arrange': write(ports.chatArrange),
            'chats.timedEffect': write(ports.chatTimedEffect),
            'chats.describe': write(ports.chatDescribe),
            'chats.delete': write(ports.chatDelete),
            'chats.bookmark': write(ports.chatBookmark),
            'chats.renameBookmark': write(ports.chatRenameBookmark),
            'chats.deleteBookmark': write(ports.chatDeleteBookmark),
            'chats.draft': editsWrite(async (context, payload) => {
                const written = await ports.chatDraft(context, payload);
                if (!('refused' in written) && payload.change !== undefined)
                    noteWrite(context, payload.history, null, payload.change);
                return written;
            }),
            'chats.step': write(ports.chatStep),
            'messages.add': write(ports.messageAdd),
            'messages.addSwipe': write(ports.messageAddSwipe),
            'messages.edit': write(ports.messageEdit),
            'messages.draftEdit': editsWrite(async (context, payload) => {
                const written = await ports.messageDraftEdit(context, payload);
                if ('outcome' in written && 'stored' in (written.outcome as WriteOutcome))
                    noteWrite(context, payload.history, payload, payload.change);
                return written;
            }),
            'messages.finishEdit': editsWrite(ports.messageFinishEdit),
            'messages.dropEdit': editsWrite(ports.messageDropEdit),
            'messages.speaker': write(ports.messageSpeaker),
            'messages.delete': write(ports.messageDelete),
            'messages.show': write(ports.messageShow),
        },
    });
}
