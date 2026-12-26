import { createEffect, createSignal } from 'solid-js';
import type { AppClient } from '@st/page/app';
import { COUNTED_FIELDS } from '../protocol.ts';
import type { CountedField, Counts as Counted, TextField } from '../protocol.ts';

// Sent with every prompt.
const PERMANENT: readonly CountedField[] = ['name', 'description', 'personality', 'scenario', 'depth_prompt'];
// A card is flagged as large above half the context, but not below this many tokens.
const LARGE_AT_LEAST = 1024;

export type Counts = {
    field: (field: TextField) => number | null;
    // Count for the greeting at `position` in card order.
    greeting: (position: number) => number | null;
    // `total`: all counted fields plus the first greeting (the one a chat starts with). `permanent`: permanent fields
    // only. `isLarge`: for the context.
    totals: () => { total: number; permanent: number; isLarge: boolean } | null;
};

// Used for a new character: the server only counts stored cards.
export const NO_COUNTS: Counts = { field: () => null, greeting: () => null, totals: () => null };

// Recounts after each `changed`, with at most one request in flight (a change during one queues a single follow-up),
// so typing doesn't outpace the server.
export function cardCounts(character: string, client: AppClient, changed: () => unknown): Counts {
    const [answered, setAnswered] = createSignal<Counted | null>(null);
    let asking = false;
    let again = false;
    const ask = () => {
        if (asking) {
            again = true;
            return;
        }
        asking = true;
        again = false;
        void client
            .send('characterEditor.counts', { character })
            .then((answer) => {
                if (answer.ok) setAnswered(answer.outcome as Counted);
            })
            .finally(() => {
                asking = false;
                if (again) ask();
            });
    };
    createEffect(changed, ask);
    const isCounted = (field: TextField): field is TextField & CountedField =>
        (COUNTED_FIELDS as readonly string[]).includes(field);
    return {
        field: (field) => (isCounted(field) ? (answered()?.counts?.fields[field] ?? null) : null),
        greeting: (position) => answered()?.counts?.greetings[position] ?? null,
        totals: () => {
            const now = answered();
            if (now === null || now.counts === null) return null;
            const { fields, greetings } = now.counts;
            const sum = (of: readonly CountedField[]) => of.reduce((so, field) => so + fields[field], 0);
            const total = sum(COUNTED_FIELDS) + (greetings[0] ?? 0);
            return {
                total,
                permanent: sum(PERMANENT),
                isLarge: total > Math.max(now.contextSize / 2, LARGE_AT_LEAST),
            };
        },
    };
}
