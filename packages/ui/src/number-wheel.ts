// A wheel turn over a focused number input of a page that isn't on the kit changes the number by its step.

const MIN_INTERVAL_MS = 25;

function turn(input: HTMLInputElement, slider: HTMLInputElement | null, deltaY: number): void {
    const value = parseFloat(input.value);
    const step = parseFloat(input.step);
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    if (isNaN(value) || isNaN(step) || step <= 0 || deltaY === 0) return;
    let next = Math.round((value + (deltaY > 0 ? -step : step)) / step) * step;
    if (!isNaN(min)) next = Math.max(next, min);
    if (!isNaN(max)) next = Math.min(next, max);
    // Steps like 0.1 don't add up exactly.
    next = Math.round(next * 1e10) / 1e10;
    input.value = String(next);
    if (slider !== null) slider.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function followNumberWheel(document: Document): void {
    let last = -Infinity;
    document.addEventListener(
        'wheel',
        (event) => {
            const input = document.activeElement;
            if (!(input instanceof HTMLInputElement) || input.type !== 'number' || !input.hasAttribute('step')) return;
            // The kit's fields take the wheel themselves.
            if (input.closest('[data-field], [data-kit]') !== null) return;
            const around =
                input.closest('.range-block-range-and-counter') ?? input.closest('div') ?? input.parentElement;
            const slider = around?.querySelector<HTMLInputElement>('input[type="range"]') ?? null;
            if (event.target !== input && (slider === null || event.target !== slider)) return;
            event.stopPropagation();
            event.preventDefault();
            if (event.timeStamp - last < MIN_INTERVAL_MS) return;
            last = event.timeStamp;
            turn(input, slider, event.deltaY);
        },
        { passive: false },
    );
}
