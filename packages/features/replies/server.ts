import { actions, RUNNING_VIEW } from './protocol.ts';
import type { RunningRound, RunningView, Start } from './protocol.ts';
import { defineFeature, entity } from '@st/server-ui';
import type { ActionContext, User, ViewContext } from '@st/server-ui';

export type Ports = {
    // Those for the line the tab is on, in the order they started, with those that failed.
    running(context: ViewContext): Promise<(Omit<RunningRound, 'here'> & { session: string | null })[]>;
    // Resolves to the round's id once the user's message is stored and the reply is asked for; null without such a
    // history. Failures that show in the chat are dismissed.
    start(context: ActionContext, payload: Start): Promise<string | null>;
    // false when no such round failed.
    dismiss(user: User, round: string): boolean;
    // Keeps what was generated; false when no such round runs.
    stop(user: User, round: string): Promise<boolean>;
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
        views: { [RUNNING_VIEW]: running },
        followChat: [RUNNING_VIEW],
        sessionClosed: (session) => ports.automatic.stop(session),
        saves: { 'replies.start': 'steps' },
        actions: {
            'replies.start': async (context, payload) => {
                const round = await ports.start(context, payload);
                if (round === null) return { rejected: 'What you were at is gone.' };
                return { changed: [RUNNING_VIEW], own: [...ownViews, RUNNING_VIEW], outcome: { round } };
            },
            'replies.dismiss': async (context, { round }) =>
                ports.dismiss(context.user, round)
                    ? { changed: [RUNNING_VIEW] }
                    : { rejected: 'This message is gone already.', changed: [RUNNING_VIEW] },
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
