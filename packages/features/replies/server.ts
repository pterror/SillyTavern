import { actions, RUNNING_VIEW } from './protocol.ts';
import type { RunningRound, RunningView } from './protocol.ts';
import { defineFeature } from '@st/server-ui';
import type { ActionContext, User, ViewContext } from '@st/server-ui';

export type Ports = {
    // In the order they started.
    running(user: User, tree: string): (Omit<RunningRound, 'here'> & { session: string | null })[];
    // Keeps what was generated; false when no such round runs.
    stop(user: User, round: string): Promise<boolean>;
    automatic: {
        in(session: string, tree: string): boolean;
        // Until `stop`, or until the session or its user stops a reply.
        start(context: ActionContext, tree: string): void;
        stop(session: string): void;
    };
};

export function repliesFeature(ports: Ports) {
    const running = async (context: ViewContext): Promise<RunningView> => {
        if (!context.chat) return { rounds: [], automatic: false };
        const { tree } = context.chat;
        return {
            rounds: ports
                .running(context.user, tree)
                .map(({ session, ...round }) => ({ ...round, here: session === context.actsFor })),
            automatic: ports.automatic.in(context.actsFor, tree),
        };
    };

    return defineFeature({
        schemas: actions,
        views: { [RUNNING_VIEW]: running },
        followChat: [RUNNING_VIEW],
        sessionClosed: (session) => ports.automatic.stop(session),
        actions: {
            'replies.stop': async (context, { round }) =>
                (await ports.stop(context.user, round))
                    ? { changed: [RUNNING_VIEW] }
                    : { rejected: 'The reply already ended.', changed: [RUNNING_VIEW] },
            'replies.automatic': async (context, { on }) => {
                if (!context.chat) return { rejected: 'Open a chat first.' };
                if (on) ports.automatic.start(context, context.chat.tree);
                else ports.automatic.stop(context.actsFor);
                return { changed: [RUNNING_VIEW] };
            },
        },
    });
}
