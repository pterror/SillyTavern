/**
 * @typedef {import('@pterror/interact-editor/reader').Overlay} Overlay
 * @typedef {import('@pterror/interact-editor/reader').Range} Range
 */

/** ms */
const DURATION = 300;

/**
 * Fades in text appended to a streamed reply. A negative `animation-delay` resumes the animation at the elapsed time,
 * so redrawing a block doesn't restart the fade.
 * @returns {Overlay & { added: (from: number, to: number) => void }}
 */
export function fadeIn() {
    /** @type {{ from: number, to: number, at: number }[]} */
    let additions = [];
    return {
        added(from, to) {
            const now = performance.now();
            additions = additions.filter(each => now - each.at < DURATION && each.to <= from);
            if (to > from) additions.push({ from, to, at: now });
        },
        ranges() {
            const now = performance.now();
            additions = additions.filter(each => now - each.at < DURATION);
            return additions.map(each => ({
                from: each.from,
                to: each.to,
                class: 'text-fade-in',
                attributes: { style: `animation-delay: -${Math.round(now - each.at)}ms` },
            }));
        },
        watch: () => () => undefined,
    };
}
