import { actions, FAILED_VIEW, queries, RUNNING_VIEW } from './protocol.ts';
import type { Failed, Itemization, Queries, RunningRound, RunningView, Start } from './protocol.ts';
import { defineFeature, entity } from '@st/server-ui';
import type { ActionContext, QueryContext, User, ViewContext } from '@st/server-ui';

export type Ports = {
    // Those for the line the tab is on, in the order they started, with those that failed.
    running(context: ViewContext): Promise<(Omit<RunningRound, 'here'> & { session: string | null })[]>;
    // Those of the line the tab is on.
    failed(context: ViewContext): Promise<Failed[]>;
    deleteFailed(user: User, history: string, ids: readonly string[]): Promise<void>;
    // Resolves once the user's message is stored, or can't be; null without such a history. Failures that show in the
    // chat are dismissed, after storing replies that weren't. `refused`: one still couldn't be, so nothing was started.
    start(
        context: ActionContext,
        payload: Start,
    ): Promise<{ round: string; isStored: boolean } | { refused: string } | null>;
    // false when no such round failed.
    dismiss(user: User, round: string): boolean;
    // Tries again to store the round's reply; `error`: why it still couldn't be. null when it has none to store.
    save(user: User, round: string): Promise<{ error: string | null } | null>;
    // Keeps what was generated; false when no such round runs.
    stop(user: User, round: string): Promise<boolean>;
    // These throw `Refused`.
    prompt(context: QueryContext, asked: Queries['replies.prompt']): Promise<Itemization>;
    promptOf(context: QueryContext, asked: Queries['replies.promptOf']): Promise<Itemization>;
    quiet(context: QueryContext, asked: Queries['replies.quiet']): Promise<string>;
    failedAnswer(context: QueryContext, asked: Queries['replies.failedAnswer']): Promise<string>;
    automatic: {
        // For the line the tab is on.
        in(context: ViewContext): Promise<boolean>;
        // Until `stop`, or until the session or its user stops a reply.
        start(context: ActionContext): Promise<void>;
        stop(session: string): void;
    };
};

// `ownViews`: other views that show the message `replies.start` stores.
export function repliesFeature(ports: Ports, ownViews: string[] = []) {
    const running = async (context: ViewContext): Promise<RunningView> => {
        if (!context.chat) return { rounds: [], automatic: false };
        return {
            // An entity, so that a push has only what was written since the last.
            rounds: (await ports.running(context)).map(({ session, ...round }) =>
                entity(`${context.session} ${RUNNING_VIEW} ${round.id}`, {
                    ...round,
                    here: session === context.actsFor,
                }),
            ),
            automatic: await ports.automatic.in(context),
        };
    };

    return defineFeature({
        schemas: actions,
        views: {
            [RUNNING_VIEW]: running,
            [FAILED_VIEW]: async (context) => (context.chat ? ports.failed(context) : []),
        },
        followChat: [RUNNING_VIEW, FAILED_VIEW],
        sessionClosed: (session) => ports.automatic.stop(session),
        querySchemas: queries,
        queries: {
            'replies.prompt': ports.prompt,
            'replies.promptOf': ports.promptOf,
            'replies.quiet': ports.quiet,
            'replies.failedAnswer': ports.failedAnswer,
        },
        saves: { 'replies.start': 'steps', 'replies.save': 'steps' },
        actions: {
            'replies.start': async (context, payload) => {
                const outcome = await ports.start(context, payload);
                if (outcome === null) return { rejected: 'What you were at is gone.' };
                if ('refused' in outcome) return { rejected: outcome.refused, changed: [RUNNING_VIEW] };
                return { changed: [RUNNING_VIEW], own: [...ownViews, RUNNING_VIEW], outcome };
            },
            'replies.dismiss': async (context, { round }) =>
                ports.dismiss(context.user, round)
                    ? { changed: [RUNNING_VIEW] }
                    : { rejected: 'This message is gone already.', changed: [RUNNING_VIEW] },
            'replies.deleteFailed': async (context, { history, ids }) => {
                await ports.deleteFailed(context.user, history, ids);
                return { changed: [FAILED_VIEW], own: [FAILED_VIEW] };
            },
            'replies.save': async (context, { round }) => {
                const saved = await ports.save(context.user, round);
                const shown = { changed: [RUNNING_VIEW], own: [...ownViews, RUNNING_VIEW] };
                if (saved === null) return { rejected: 'This reply is saved or gone already.', ...shown };
                return saved.error === null ? shown : { rejected: saved.error, ...shown };
            },
            'replies.stop': async (context, { round }) =>
                (await ports.stop(context.user, round))
                    ? { changed: [RUNNING_VIEW] }
                    : { rejected: 'The reply already ended.', changed: [RUNNING_VIEW] },
            'replies.automatic': async (context, { on }) => {
                if (!context.chat) return { rejected: 'Open a tab with messages first.' };
                if (on) await ports.automatic.start(context);
                else ports.automatic.stop(context.actsFor);
                return { changed: [RUNNING_VIEW] };
            },
        },
    });
}
