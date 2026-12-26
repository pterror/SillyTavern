import type { Overlay } from '@pterror/interact-text/viewer';

/** In ms. */
const DURATION = 300;

/**
 * Fades in what is added to a text. A negative `animation-delay` resumes the animation at the elapsed time, so drawing a
 * block again doesn't start it over.
 */
export function fadeIn(): Overlay & { added: (from: number, to: number) => void } {
    let additions: { from: number; to: number; at: number }[] = [];
    return {
        added(from, to) {
            const now = performance.now();
            additions = additions.filter((each) => now - each.at < DURATION && each.to <= from);
            if (to > from) additions.push({ from, to, at: now });
        },
        ranges() {
            const now = performance.now();
            additions = additions.filter((each) => now - each.at < DURATION);
            return additions.map((each) => ({
                from: each.from,
                to: each.to,
                class: 'text-fade-in',
                attributes: { style: `animation-delay: -${Math.round(now - each.at)}ms` },
            }));
        },
        watch: () => () => undefined,
    };
}
