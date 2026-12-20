import { createSignal } from 'solid-js';

export type { OnChange } from './api.ts';

/**
 * The value a control shows: what the user changed it to, until `given()` changes, then `given()`. While changes
 * `send` sent are unsettled, `given()` becoming one of them keeps the newest shown, so `given()` catching up with an
 * earlier change can't undo later ones. If the newest change sent is refused, `given()` is shown again. `same`:
 * whether two values are one value (`given()` may hand out equal copies of what was sent).
 */
export function drafted<T>(
    control: { settle: (until: PromiseLike<unknown>) => void },
    given: () => T,
    same: (a: T, b: T) => boolean = Object.is,
) {
    const [draft, setDraft] = createSignal(() => given());
    // The newest value set while changes were unsettled, and the values sent since none was.
    const [held, setHeld] = createSignal<{ value: T; sent: readonly T[] } | null>(null);
    let count = 0;
    let newest = 0;
    const value = (): T => {
        const at = held();
        const now = given();
        return at !== null && at.sent.some((each) => same(each, now)) ? at.value : draft();
    };
    const set = (next: T) => {
        setDraft(() => next);
        if (count > 0) setHeld((at) => (at === null ? null : { ...at, value: next }));
    };
    // Shows `next` and sends it with `onChange`, unless it is already the given value and nothing is unsettled.
    const send = (next: T, onChange: (next: T) => PromiseLike<unknown> | void) => {
        set(next);
        if (count === 0 && same(next, given())) return;
        const until = onChange(next);
        if (until === undefined) return;
        const id = ++newest;
        count++;
        setHeld((at) => ({ value: next, sent: [...(at?.sent ?? []), next] }));
        control.settle(until);
        const settled = () => {
            if (--count === 0) setHeld(null);
        };
        until.then(settled, () => {
            settled();
            if (id !== newest) return;
            setHeld(null);
            setDraft(() => given());
        });
    };
    return { value, set, send };
}

type Change = { wait: (until: PromiseLike<unknown>) => void };

/** An interact `on<Value>Change` that holds the change on the app's promise, and shows its state at the control. */
export function held<T>(
    control: { settle: (until: PromiseLike<unknown>) => void },
    onChange: (next: T) => PromiseLike<unknown> | void,
): (next: T, change: Change) => void {
    return (next, change) => {
        const until = onChange(next);
        if (until === undefined) return;
        change.wait(until);
        control.settle(until);
    };
}

/** Runs an app's onChange outside interact's bound values: `revert` runs if it rejects. */
export function sent(
    control: { settle: (until: PromiseLike<unknown>) => void },
    until: PromiseLike<unknown> | void,
    revert: () => void,
): void {
    if (until === undefined) return;
    control.settle(until);
    until.then(undefined, revert);
}
