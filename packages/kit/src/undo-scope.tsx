import { createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { drawChild } from './view.ts';
import type { UndoScopeProps, UndoScopes } from './api.ts';

export type { UndoScopes } from './api.ts';

const MOVED = Symbol('undo scope focus moved');

type Entered = { part: () => unknown; region: HTMLElement };
type Inner = UndoScopes<unknown> & { [MOVED]: (entered?: Entered) => void };

// A focus event the innermost scope around its target has already taken.
const taken = new WeakSet<Event>();

/** Reports which `UndoScope` given it as `of` holds focus, and its part; null while focus is in none. */
export function undoScopes<P>(): UndoScopes<P> {
    const [entered, setEntered] = createSignal<Entered | null>(null, { equals: false });
    const scopes: Inner = {
        // The scope focus last came into, while focus is still in it: a focused element's removal fires no focusout
        // in every browser, so containment is checked as it is read.
        focused: () => {
            const now = entered();
            if (now === null || !now.region.contains(now.region.ownerDocument.activeElement)) return null;
            return now.part() as never;
        },
        [MOVED]: (next) => setEntered((before) => next ?? before),
    };
    return scopes as unknown as UndoScopes<P>;
}

/**
 * A region whose controls belong to the undoable `part`. Focus in it, outside any scope nested in it, makes `of`
 * report `part`. Draws no box of its own.
 */
export function UndoScope(props: UndoScopeProps<unknown>): JSX.Element {
    const scopes = () => props.of as unknown as Inner;
    const take = (event: FocusEvent) => {
        if (taken.has(event)) return false;
        taken.add(event);
        return true;
    };
    return (
        <div
            data-kit="undo-scope"
            onFocusIn={(event) => {
                if (take(event)) scopes()[MOVED]({ part: () => props.part, region: event.currentTarget });
            }}
            // Focus leaving for no scope enters none; this has `focused` read again.
            onFocusOut={(event) => {
                if (take(event)) scopes()[MOVED]();
            }}
        >
            {drawChild(props.children)}
        </div>
    );
}
