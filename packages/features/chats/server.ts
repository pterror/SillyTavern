import { actions, LINE_VIEW, queries } from './protocol.ts';
import type {
    Actions,
    ChatOf,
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

type Near = Messages & { near: ({ before: Message[] | null; after: Message[] | null } | null)[] };

// A null answer: there is no such chat, or no such point in it.
export type Reads = {
    // The last `limit` messages of the tab's line.
    line(context: ViewContext, limit: number): Promise<LineView>;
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
    [T in Exclude<keyof Actions, 'chats.more'> as `${T extends `messages.${string}` ? 'message' : 'chat'}${Capitalize<WriteOf<T>>}`]: (
        context: ViewContext,
        payload: Actions[T],
    ) => Promise<Written>;
};

export type Ports = Reads & Changes;

export const PART = 30;

// How much of the line the tab shows, while it is in that chat.
const shownPart = v.object({ history: v.string(), parts: v.pipe(v.number(), v.integer(), v.minValue(1)) });

export function chatsFeature(ports: Ports) {
    const state = sessionState<v.InferOutput<typeof shownPart>>('chats', shownPart);
    const partsOf = (context: ViewContext) => {
        const shown = state.get(context.session);
        return shown && shown.history === context.chat?.tree ? shown.parts : 1;
    };
    const answered = (written: Written): ActionResult =>
        'refused' in written
            ? { rejected: written.refused }
            : { changed: [], own: [LINE_VIEW], ...('outcome' in written ? { outcome: written.outcome } : {}) };
    const write =
        <P>(run: (context: ViewContext, payload: P) => Promise<Written>) =>
        async (context: ViewContext, payload: P) =>
            answered(await run(context, payload));

    return defineFeature({
        schemas: actions,
        views: { [LINE_VIEW]: (context) => ports.line(context, partsOf(context) * PART) },
        followChat: [LINE_VIEW],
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
        saves: { 'chats.draft': 'steps' },
        actions: {
            'chats.more': async (context) => {
                if (!context.chat) return { rejected: 'Open a chat first.' };
                state.set(context.session, { history: context.chat.tree, parts: partsOf(context) + 1 });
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
            'chats.draft': write(ports.chatDraft),
            'chats.step': write(ports.chatStep),
            'messages.add': write(ports.messageAdd),
            'messages.addSwipe': write(ports.messageAddSwipe),
            'messages.edit': write(ports.messageEdit),
            'messages.speaker': write(ports.messageSpeaker),
            'messages.delete': write(ports.messageDelete),
            'messages.show': write(ports.messageShow),
        },
    });
}
