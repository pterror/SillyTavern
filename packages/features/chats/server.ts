import {
    actions,
    BOX_VIEW,
    CARD_STYLES_VIEW,
    CHANGES_VIEW,
    editKey,
    EDITS_VIEW,
    MESSAGES_VIEW,
    queries,
} from './protocol.ts';
import type {
    Actions,
    BoxView,
    CardStylesView,
    ChangesView,
    Draft,
    EditsView,
    Held,
    Info,
    Lines,
    Listed,
    Message,
    Messages,
    Part,
    Present,
    Queries,
    Reached,
    WaitingFile,
    Who,
} from './protocol.ts';
import * as v from 'valibot';
import { defineFeature, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, QueryContext, ViewContext } from '@st/server-ui';
import type { WriteOutcome } from '@st/protocol/documents';

type Near = Messages & { near: ({ before: Message[] | null; after: Message[] | null } | null)[] };

// A null answer: there is no such history, or no such point in it.
export type Reads = {
    // The tab's line, each part with more of it above the one before. `before`: the part the page has now, which none
    // has less than.
    messages(context: ViewContext, before: unknown): AsyncIterable<unknown>;
    // What is typed and waits to be sent at the end of the tab's line.
    box(context: ViewContext): Promise<(Draft & { history: string; files: WaitingFile[] }) | null>;
    // The unfinished edits of messages in the tab's history, by `editKey`.
    edits(context: ViewContext): Promise<Record<string, string>>;
    changes(context: ViewContext): Promise<ChangesView>;
    cardStyles(context: ViewContext): Promise<CardStylesView>;
    read(context: QueryContext, asked: Queries['messages.read']): Promise<Part | null>;
    near(context: QueryContext, asked: Queries['messages.near']): Promise<Near | null>;
    held(context: QueryContext, asked: Queries['chats.held']): Promise<Held[] | null>;
    present(context: QueryContext, asked: Queries['chats.present']): Promise<Present[] | null>;
    who(context: QueryContext, asked: Queries['chats.who']): Promise<Who[] | null>;
    of(context: QueryContext, asked: Queries['states.of']): Promise<{ states: Listed[]; next: string | null }>;
    last(context: QueryContext, asked: Queries['states.last']): Promise<Listed | null>;
    // null for each that is gone.
    info(context: QueryContext, asked: Queries['states.info']): Promise<(Info | null)[]>;
    lines(context: QueryContext, asked: Queries['chats.lines']): Promise<Lines | null>;
};

// `refused`: said to the user. Otherwise what the action answers with, if anything.
export type Written = { refused: string } | { outcome?: unknown };

// `chats.hold`: `chatHold`.
type PortOf<T> = T extends `${infer About}s.${infer Name}` ? `${About}${Capitalize<Name>}` : never;
export type Changes = {
    [T in keyof Actions as PortOf<T>]: (context: ActionContext, payload: Actions[T]) => Promise<Written>;
};

export type Ports = Reads & Changes;

// While the tab is in that chat: `includes` of `EditsView`, and that of `BoxView` as `box`.
const ownWrites = v.object({
    history: v.string(),
    includes: v.record(v.string(), v.string()),
    box: v.nullable(v.string()),
});

export function chatsFeature(ports: Ports) {
    const state = sessionState<v.InferOutput<typeof ownWrites>>('chats', ownWrites);
    const writesIn = (session: string, history: string) => {
        const writes = state.get(session);
        return writes?.history === history ? writes : { history, includes: {} as Record<string, string>, box: null };
    };
    const answered = (written: Written): ActionResult =>
        'refused' in written
            ? { rejected: written.refused }
            : {
                  changed: [],
                  own: [MESSAGES_VIEW, BOX_VIEW, CHANGES_VIEW, CARD_STYLES_VIEW],
                  ...('outcome' in written ? { outcome: written.outcome } : {}),
              };
    const write =
        <P>(run: (context: ActionContext, payload: P) => Promise<Written>) =>
        async (context: ActionContext, payload: P) =>
            answered(await run(context, payload));
    // A write of a tab's text and its note, and a read of both, never run at once: a view with one and not the other
    // would make the editor lay its own typing over text that has it, or drop it.
    const turns = new Map<string, Promise<unknown>>();
    const inTurn = <T>(session: string, run: () => Promise<T>): Promise<T> => {
        const turn = (turns.get(session) ?? Promise.resolve()).then(run);
        const over = turn
            .catch(() => {})
            .finally(() => {
                if (turns.get(session) === over) turns.delete(session);
            });
        turns.set(session, over);
        return turn;
    };
    const edits = async (context: ViewContext): Promise<EditsView> => {
        if (!context.chat) return null;
        const history = context.chat.tree;
        return inTurn(context.session, async () => ({
            history,
            edits: await ports.edits(context),
            includes: writesIn(context.session, history).includes,
        }));
    };
    const box = (context: ViewContext): Promise<BoxView> =>
        inTurn(context.session, async () => {
            const draft = await ports.box(context);
            return draft && { ...draft, includes: writesIn(context.session, draft.history).box };
        });
    const editsWrite =
        <P>(run: (context: ActionContext, payload: P) => Promise<Written>) =>
        async (context: ActionContext, payload: P): Promise<ActionResult> => {
            const result = await inTurn(context.session, () => write(run)(context, payload));
            return 'rejected' in result
                ? { ...result, changed: [EDITS_VIEW, BOX_VIEW] }
                : { ...result, own: [MESSAGES_VIEW, BOX_VIEW, EDITS_VIEW] };
        };
    // Notes a write of the tab's text, so its editor can tell what the view's text has of its own.
    const noteWrite = (context: ViewContext, history: string, of: Reached | null, change: string) => {
        if (context.chat?.tree !== history) return;
        const now = writesIn(context.session, history);
        state.set(context.session, {
            ...now,
            ...(of === null ? { box: change } : { includes: { ...now.includes, [editKey(of)]: change } }),
        });
    };

    return defineFeature({
        schemas: actions,
        views: {
            [MESSAGES_VIEW]: (context, before) => ports.messages(context, before),
            [BOX_VIEW]: box,
            [EDITS_VIEW]: edits,
            [CHANGES_VIEW]: ports.changes,
            [CARD_STYLES_VIEW]: ports.cardStyles,
        },
        followChat: [MESSAGES_VIEW, BOX_VIEW, EDITS_VIEW, CHANGES_VIEW, CARD_STYLES_VIEW],
        state,
        querySchemas: queries,
        queries: {
            'messages.read': ports.read,
            'messages.near': ports.near,
            'chats.held': ports.held,
            'chats.present': ports.present,
            'chats.who': ports.who,
            'states.of': ports.of,
            'states.last': ports.last,
            'states.info': ports.info,
            'chats.lines': ports.lines,
        },
        saves: {
            'chats.hold': 'steps',
            'chats.join': 'steps',
            'chats.leave': 'steps',
            'chats.arrange': 'steps',
            'chats.timedEffect': 'steps',
            'states.describe': 'steps',
            'chats.draft': 'steps',
            'chats.attach': 'files',
            'chats.import': 'steps',
            'messages.add': 'steps',
            'messages.edit': 'steps',
            'messages.delete': 'steps',
            'messages.speaker': 'steps',
            'messages.draftEdit': 'steps',
            'messages.finishEdit': 'steps',
            'messages.greetingText': 'steps',
            'messages.dropEdit': 'steps',
        },
        actions: {
            'chats.start': write(ports.chatStart),
            'chats.open': write(ports.chatOpen),
            'chats.hold': write(ports.chatHold),
            'chats.join': write(ports.chatJoin),
            'chats.leave': write(ports.chatLeave),
            'chats.arrange': write(ports.chatArrange),
            'chats.timedEffect': write(ports.chatTimedEffect),
            'states.describe': write(ports.stateDescribe),
            'chats.bookmark': write(ports.chatBookmark),
            'chats.changeBookmark': write(ports.chatChangeBookmark),
            'chats.deleteBookmark': write(ports.chatDeleteBookmark),
            'chats.draft': editsWrite(async (context, payload) => {
                const written = await ports.chatDraft(context, payload);
                if (!('refused' in written) && payload.change !== undefined)
                    noteWrite(context, payload.history, null, payload.change);
                return written;
            }),
            'chats.waitingFiles': write(ports.chatWaitingFiles),
            'chats.attach': write(ports.chatAttach),
            'chats.import': write(ports.chatImport),
            'chats.step': write(ports.chatStep),
            'messages.add': write(ports.messageAdd),
            'messages.addSwipe': write(ports.messageAddSwipe),
            'messages.edit': write(ports.messageEdit),
            'messages.draftEdit': editsWrite(async (context, payload) => {
                const written = await ports.messageDraftEdit(context, payload);
                if ('outcome' in written && 'stored' in (written.outcome as WriteOutcome))
                    noteWrite(context, payload.history, payload.of, payload.change);
                return written;
            }),
            'messages.finishEdit': editsWrite(ports.messageFinishEdit),
            'messages.greetingText': write(ports.messageGreetingText),
            'messages.dropEdit': editsWrite(ports.messageDropEdit),
            'messages.speaker': write(ports.messageSpeaker),
            'messages.delete': write(ports.messageDelete),
            'messages.show': write(ports.messageShow),
            'messages.useGreeting': write(ports.messageUseGreeting),
        },
    });
}
