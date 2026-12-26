/**
 * Calls `run` once `ms` have passed; while the pointer or focus is on `element` then, or the page isn't in view, it
 * waits that long again. Returns its end.
 */
export function whenLeftAlone(element: HTMLElement, ms: number, run: () => void): () => void {
    const check = () => {
        const isInUse = element.matches(':hover') || element.contains(document.activeElement) || document.hidden;
        if (isInUse) timer = setTimeout(check, ms);
        else run();
    };
    let timer = setTimeout(check, ms);
    return () => clearTimeout(timer);
}
