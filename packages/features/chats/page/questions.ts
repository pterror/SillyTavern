import { createSignal, untrack } from 'solid-js';
import type { ActionResult } from '@st/page/app';
import type { Actions, Changed } from '../protocol.ts';

/** Whether a change is for the other lines through the state too (see `how` in the protocol); empty while unsaid. */
export type Way = { readonly how?: NonNullable<Actions['chats.hold']['how']> };

export type Asked = {
    /** How many other lines go through the state. */
    readonly others: number;
    readonly removes: boolean;
    /** Makes the change; rejects with a Text if it can't be made. */
    readonly choose: (way: Way) => Promise<void>;
};
type Question = Asked & { readonly dropped: (() => void) | undefined };

type StateChange<T> = {
    /** The state's message; null for the start. */
    at: string | null;
    /** Whether the state goes. */
    removes?: boolean;
    /** What the user said already. */
    way?: Way;
    send: (way: Way) => Promise<ActionResult>;
    /** Told the outcome once it is made. */
    made?: (outcome: T) => unknown;
    /** Told when the user gives it up, or asks for another change to the state instead. */
    dropped?: () => void;
};

/**
 * Changes to states, each made at once unless other lines go through the state: then the user is asked at the state
 * whether it is for those too.
 */
export function stateQuestions(done: (answer: Promise<ActionResult>) => Promise<unknown>) {
    const [asked, setAsked] = createSignal<ReadonlyMap<string | null, Question>>(new Map());
    const put = (at: string | null, question: Question | null) => {
        setAsked((now) => {
            const next = new Map(now);
            if (question === null) next.delete(at);
            else next.set(at, question);
            return next;
        });
    };
    const drop = (at: string | null) => {
        const question = untrack(asked).get(at);
        put(at, null);
        question?.dropped?.();
    };
    return {
        at: (state: string | null): Asked | null => asked().get(state) ?? null,
        /**
         * Resolves to true once it is made, or to false once the user is asked. Rejects with a Text if it can't be made.
         */
        async change<T>({ at, removes = false, way = {}, send, made, dropped }: StateChange<T>): Promise<boolean> {
            const make = async (chosen: Way) => {
                const outcome = await done(send(chosen));
                const { done: isDone = true, others = 0 } = (outcome ?? {}) as Partial<Changed>;
                if (!isDone) {
                    drop(at);
                    put(at, { others, removes, choose: async (next) => void (await make(next)), dropped });
                    return false;
                }
                put(at, null);
                await made?.(outcome as T);
                return true;
            };
            return await make(way);
        },
        drop,
    };
}

export type StateQuestions = ReturnType<typeof stateQuestions>;
