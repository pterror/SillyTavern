import { DEV, Show, createContext, createEffect, createSignal, createUniqueId, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { isText, text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Help } from './help.tsx';
import { TextView, useTextString } from './text.tsx';
import { drawChild } from './view.ts';
import type { FieldProps } from './api.ts';

const NOT_SAVED = text`Not saved.`;

type Frame = {
    readonly labelId: string;
    readonly describedBy: Accessor<string>;
    readonly label: Text;
    readonly settle: (until: PromiseLike<unknown>) => void;
};

const FieldContext = createContext<Frame | null>(null);

/** What a promise's rejection says, as a Text: its reason if it is one. */
export const failureOf = (reason: unknown): Text => (isText(reason) ? reason : NOT_SAVED);

/**
 * A promise's state as the control shows it: busy while it runs, and its failure until the next one settles. A later
 * promise replaces an earlier one, whose settling is then ignored.
 */
export function createSettle(): {
    busy: Accessor<boolean>;
    failure: Accessor<Text | null>;
    settle: (until: PromiseLike<unknown>) => void;
} {
    const [busy, setBusy] = createSignal(false);
    const [failure, setFailure] = createSignal<Text | null>(null);
    let latest: PromiseLike<unknown> | undefined;
    const settle = (until: PromiseLike<unknown>) => {
        latest = until;
        setBusy(true);
        until.then(
            () => {
                if (latest !== until) return;
                setBusy(false);
                setFailure(null);
            },
            (reason: unknown) => {
                if (latest !== until) return;
                setBusy(false);
                setFailure(failureOf(reason));
            },
        );
    };
    return { busy, failure, settle };
}

// A field drawn again with the same `reveal` leaves the focus where it is.
const revealed = new WeakSet<object>();
const FOCUSABLE = 'input, textarea, select, button, [contenteditable="true"], [tabindex="0"]';

/**
 * The frame for one labeled value: its label (with its unit), help, the control, what went wrong, and adornments (where
 * the value comes from, unset, reset). The control inside takes its name and description from the frame; a second
 * control beside it (a secret pick's new key) is named by its own `label`.
 */
export function Field(props: FieldProps): JSX.Element {
    const id = createUniqueId();
    const { busy, failure, settle } = createSettle();
    const shown = () => props.error ?? failure() ?? undefined;
    let root!: HTMLDivElement;
    let control!: HTMLDivElement;
    createEffect(
        () => props.reveal,
        (reveal) => {
            if (!reveal || revealed.has(reveal)) return;
            revealed.add(reveal);
            // A page being opened is attached and shown only after its effects have run.
            requestAnimationFrame(() => {
                root.scrollIntoView({ block: 'center' });
                control.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
            });
        },
    );
    const frame: Frame = {
        labelId: `${id}-label`,
        describedBy: () =>
            [shown() === undefined ? [] : [`${id}-error`], props.help === undefined ? [] : [`${id}-help`]]
                .flat()
                .join(' '),
        get label() {
            return props.label;
        },
        settle,
    };
    return (
        <div
            ref={root}
            data-kit="field"
            data-setting={props.setting}
            data-of={props.of}
            data-invalid={shown() === undefined ? undefined : ''}
            aria-busy={busy() ? 'true' : undefined}
        >
            <span data-part="label" id={frame.labelId}>
                <TextView text={props.label} />
                <Show when={props.unit}>
                    {(unit) => (
                        <span data-part="unit">
                            {' '}
                            <TextView text={text`(${unit()})`} />
                        </span>
                    )}
                </Show>
            </span>
            <Show when={props.help}>{(help) => <Help id={`${id}-help`} about={props.label} text={help()} />}</Show>
            <div data-part="control" ref={control}>
                <FieldContext value={frame}>{drawChild(props.children)}</FieldContext>
            </div>
            <Show when={props.adornments}>
                <div data-part="adornments">{drawChild(props.adornments)}</div>
            </Show>
            <Show when={props.links}>
                <div data-part="links">{drawChild(props.links)}</div>
            </Show>
            <Show when={shown()}>
                {(error) => (
                    <p data-part="error" id={`${id}-error`}>
                        <TextView text={error()} />
                    </p>
                )}
            </Show>
        </div>
    );
}

/**
 * How a control is named and reports its changes: by its Field, or else by its own `label` (an accessible name with
 * no visible label), its failures then shown beside it by `Standalone`. A control with neither is refused. In a Field,
 * its own `label` names it instead of the Field's; it is still described and settled by the Field.
 */
export function useControl(props: { label?: Text | undefined }): {
    outside: Accessor<Readonly<{ [name: string]: string }>>;
    name: Accessor<string | undefined>;
    framed: boolean;
    settle: (until: PromiseLike<unknown>) => void;
    failure: Accessor<Text | null>;
    busy: Accessor<boolean>;
} {
    const frame = useContext(FieldContext);
    const string = useTextString();
    const own = createSettle();
    if (frame === null && props.label === undefined) {
        const message = 'A kit control needs a Field or a label.';
        if (DEV !== undefined) throw new TypeError(message);
        console.error(message);
    }
    if (frame !== null)
        return {
            outside: () =>
                props.label === undefined
                    ? { label: frame.labelId, description: frame.describedBy() }
                    : { description: frame.describedBy() },
            // Not every widget is named by `outside.label` (a switch is named by its content or `label`).
            name: () => string(props.label ?? frame.label),
            framed: true,
            settle: frame.settle,
            failure: () => null,
            busy: () => false,
        };
    return {
        outside: () => ({}),
        name: () => (props.label === undefined ? undefined : string(props.label)),
        framed: false,
        settle: own.settle,
        failure: own.failure,
        busy: own.busy,
    };
}

/** A control or action outside a Field: its failure as a note after it. */
export function Standalone(props: {
    state: { failure: Accessor<Text | null>; busy: Accessor<boolean> };
    kit: string;
    onConfirm?: (() => void) | undefined;
    children: JSX.Element;
}): JSX.Element {
    return (
        <span
            onKeyDown={(event: KeyboardEvent) => {
                const confirm = props.onConfirm;
                if (confirm === undefined || event.key !== 'Enter' || event.isComposing) return;
                if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
                // After the control's own handling of the key, which commits what it holds.
                queueMicrotask(confirm);
            }}
            data-kit={props.kit}
            data-failed={props.state.failure() === null ? undefined : ''}
            aria-busy={props.state.busy() ? 'true' : undefined}
        >
            {props.children}
            <Show when={props.state.failure()}>
                {(failure) => (
                    <span data-part="note" role="alert">
                        <TextView text={failure()} />
                    </span>
                )}
            </Show>
        </span>
    );
}
