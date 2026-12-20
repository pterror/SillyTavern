// Every control takes `value` and `onChange(next)`: a returned promise keeps the new value shown until it settles,
// and reverts it with a visible "not saved" state if it rejects (interact's `change.wait`). A change the app neither
// returns a promise for nor takes into `value` is refused.

export type OnChange<T> = (next: T) => PromiseLike<unknown> | void;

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
