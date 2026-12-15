import { createEffect, createSignal } from 'solid-js';
import type { TextField } from '../protocol.ts';
import type { CardCounts } from './ports.ts';

// The fields `CardCounts` counts, in its order (public/scripts/card-token-texts.js), and whether each is sent with
// every prompt (permanent).
export const COUNTED: { field: TextField | 'name'; permanent: boolean }[] = [
    { field: 'name', permanent: true },
    { field: 'description', permanent: true },
    { field: 'personality', permanent: true },
    { field: 'scenario', permanent: true },
    { field: 'mes_example', permanent: false },
    { field: 'system_prompt', permanent: false },
    { field: 'post_history_instructions', permanent: false },
    { field: 'depth_prompt', permanent: true },
    { field: 'creator_notes', permanent: false },
];
export type Counts = {
    field: (field: TextField) => number | null;
    // The greeting's at `position` in the card's order.
    greeting: (position: number) => number | null;
    // Every counted field's and the first greeting's (the one a chat starts with); the permanent fields' alone.
    totals: () => { total: number; permanent: number } | null;
};

// The card's counts, asked for again after each `changed`: one ask at a time, the next once it is answered, so typing
// asks for no more counts than the server gives.
export function cardCounts(avatar: string, count: CardCounts, changed: () => unknown): Counts {
    const [counts, setCounts] = createSignal<number[] | null>(null);
    let asking = false;
    let again = false;
    const ask = () => {
        if (asking) {
            again = true;
            return;
        }
        asking = true;
        again = false;
        void count(avatar)
            .then((answer) => {
                if (answer !== null) setCounts(answer);
            })
            .finally(() => {
                asking = false;
                if (again) ask();
            });
    };
    createEffect(changed, ask);
    const at = (index: number) => counts()?.[index] ?? null;
    return {
        field: (field) => {
            const index = COUNTED.findIndex((each) => each.field === field);
            return index < 0 ? null : at(index);
        },
        greeting: (position) => at(COUNTED.length + position),
        totals: () => {
            const now = counts();
            if (now === null) return null;
            const fields = COUNTED.map((each, index) => ({ ...each, count: now[index] ?? 0 }));
            const permanent = fields.reduce((sum, each) => sum + (each.permanent ? each.count : 0), 0);
            const total = fields.reduce((sum, each) => sum + each.count, 0) + (now[COUNTED.length] ?? 0);
            return { total, permanent };
        },
    };
}
