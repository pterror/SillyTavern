import { createEffect, createRoot } from 'solid-js';
import type { Client } from '@st/page/client';
import { RUNNING_VIEW } from '../protocol.ts';
import type { RunningView } from '../protocol.ts';

export type { RunningRound, RunningView } from '../protocol.ts';

export type OldPage = {
    // Called with the replies running in the shown chat, now and after each change.
    running(view: RunningView): void;
};

export function repliesCompat(client: Client, old: OldPage) {
    const view = client.view<RunningView>(RUNNING_VIEW);
    createRoot(() => {
        createEffect(
            // Reads every field: the view updates them in place.
            () => JSON.stringify(view() ?? null),
            (shown: string) => {
                const now = JSON.parse(shown) as RunningView | null;
                if (now) old.running({ ...now, rounds: now.rounds.filter((round) => round.error === null) });
            },
        );
    });
    const told = async (type: string, payload: unknown): Promise<string | null> => {
        const answer = await client.send(type, payload);
        return answer.ok ? null : answer.error;
    };
    return {
        // Resolve to an error message, or null.
        stop: (round: string) => told('replies.stop', { round }),
        setAutomatic: (on: boolean) => told('replies.automatic', { on }),
    };
}

export type RepliesCompat = ReturnType<typeof repliesCompat>;
