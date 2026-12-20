export type { OnChange } from './api.ts';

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
