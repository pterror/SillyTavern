import { Show, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useUi } from '@st/page/context';
import { elementSetup } from '@st/page/element';

// A line drawn as it reads, edited in place when clicked: Enter or leaving the field keeps it, Escape doesn't.
export function Editable(props: {
    value: string;
    label: string;
    class: string;
    onSave: (value: string) => void;
    children: JSX.Element;
}) {
    const { focusActions } = useUi();
    const [editing, setEditing] = createSignal(false);
    const done = (value: string | null) => {
        setEditing(false);
        if (value !== null && value !== props.value) props.onSave(value);
    };
    return (
        <Show
            when={editing()}
            fallback={
                <div
                    class={props.class}
                    role="button"
                    tabindex={0}
                    aria-label={props.label}
                    onClick={() => setEditing(true)}
                    ref={elementSetup<HTMLDivElement>((element) =>
                        focusActions.attach(element, { activate: () => void setEditing(true) }),
                    )}
                >
                    {props.children}
                </div>
            }
        >
            <Field value={props.value} label={props.label} class={props.class} onDone={done} />
        </Show>
    );
}

function Field(props: { value: string; label: string; class: string; onDone: (value: string | null) => void }) {
    const { focusActions } = useUi();
    let field: HTMLInputElement | undefined;
    let finished = false;
    const finish = (value: string | null) => {
        if (finished) return;
        finished = true;
        props.onDone(value);
    };
    onSettled(() => {
        if (!field) return;
        const input = field;
        input.focus();
        return focusActions.attach(input, {
            cancel: () => finish(null),
            confirm: () => finish(input.value),
        });
    });
    return (
        <input
            ref={(element) => (field = element)}
            class={`${props.class} wb-editing`}
            aria-label={props.label}
            value={props.value}
            onBlur={(event) => finish(event.currentTarget.value)}
        />
    );
}
