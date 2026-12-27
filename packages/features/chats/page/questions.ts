import { createSignal, untrack } from 'solid-js';
import type { ActionResult } from '@st/page/app';
import type { Actions, Changed } from '../protocol.ts';
import { keyed } from './keyed.ts';

/**
 * Whether a change is for the other lines through the state too (see `how` in the protocol), and whether one to what
 * still is a card's greeting is for the card too (`card` of `messages.finishEdit`); each left out while unsaid.
 */
export type Way = { readonly how?: NonNullable<Actions['chats.hold']['how']>; readonly card?: boolean };

export type Asked = {
    /** How many other lines go through the state. */
    readonly others: number;
    readonly removes: boolean;
    /** Whether the state is on none but those lines. */
    readonly isElsewhere: boolean;
    /** Whether it asks about the card instead: the message still is its greeting, which can change with it. */
    readonly isOfCard: boolean;
    /** Makes the change the way said, with what was said before; rejects with a Text if it can't be made. */
    readonly choose: (way: Way) => Promise<void>;
};
type Question = Asked & { readonly dropped: (() => void) | undefined };

type StateChange<T> = {
    /** The state's message; null for the start. A greeting no message stands for goes by its edit's key. */
    at: string | null;
    /** Whether the state goes. */
    removes?: boolean;
    /** Whether the state isn't on the line shown; `at` is then the one of that line to ask at. */
    isElsewhere?: boolean;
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
    const askedAt = keyed(() => new Map([...asked()].map(([at, question]) => [at ?? 'start', question])));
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
        at: (state: string | null): Asked | null => askedAt(state ?? 'start') ?? null,
        /**
         * Resolves to true once it is made, or to false once the user is asked. Rejects with a Text if it can't be made.
         */
        async change<T>(change: StateChange<T>): Promise<boolean> {
            const { at, removes = false, isElsewhere = false, send, made, dropped } = change;
            const make = async (chosen: Way): Promise<boolean> => {
                const outcome = await done(send(chosen));
                const {
                    done: isDone = true,
                    others = 0,
                    greeting: isOfCard = false,
                } = (outcome ?? {}) as Partial<Changed>;
                if (!isDone) {
                    // The one line is the state's own, so nothing else changes with it.
                    if (!isOfCard && isElsewhere && others === 1) return await make({ ...chosen, how: 'inPlace' });
                    drop(at);
                    const choose = async (next: Way) => void (await make({ ...chosen, ...next }));
                    put(at, { others, removes, isElsewhere, isOfCard, choose, dropped });
                    return false;
                }
                put(at, null);
                await made?.(outcome as T);
                return true;
            };
            return await make({});
        },
        drop,
    };
}

export type StateQuestions = ReturnType<typeof stateQuestions>;
