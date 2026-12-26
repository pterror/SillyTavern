import { createEffect, createMemo, createSignal, flush } from 'solid-js';

const SLICE = 100;

/**
 * Draws a long page of rows a slice per frame, so that the first are there soon and nothing else waits for the rest.
 * `page`: names the rows as a whole; under the same name, what was drawn stays. `atOnce`: how many rows of
 * another page its first frame needs, besides a slice.
 */
export function createSlices<T>(options: { rows: () => readonly T[]; page: () => string; atOnce: () => number }) {
    const { rows, atOnce } = options;
    // Another object each time the rows are others, so that rows shown again start anew.
    const page = createMemo(() => ({ name: options.page() }), { equals: (a, b) => a.name === b.name });
    const first = createMemo(() => ({ page: page(), count: atOnce() + SLICE }));
    const [grown, setGrown] = createSignal<{ page: object | null; count: number }>({ page: null, count: 0 });
    const count = () => (grown().page === page() ? Math.max(grown().count, first().count) : first().count);
    const isWhole = () => count() >= rows().length;
    createEffect(
        () => (isWhole() ? null : { page: page(), count: count() }),
        (drawn) => {
            if (!drawn) return;
            const frame = requestAnimationFrame(() => {
                setGrown({ ...drawn, count: drawn.count + SLICE });
            });
            return () => cancelAnimationFrame(frame);
        },
    );
    return {
        rows: () => (isWhole() ? rows() : rows().slice(0, count())),
        isWhole,
        /** Draws the rest now. */
        finish() {
            setGrown({ page: page(), count: Infinity });
            flush();
        },
    };
}
