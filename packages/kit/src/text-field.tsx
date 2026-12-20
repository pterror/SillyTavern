import { Show, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { TextField as InteractTextField } from '@pterror/interact-solid/2/text-field';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { sent } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { focusesBy } from './focus.ts';
import { useTextString } from './text.tsx';
import type { TextFieldProps } from './api.ts';

const TYPES = { text: 'text', search: 'search', secret: 'password' } as const;

/**
 * One line of text. `text` and `secret` (masked) send what was typed when it is committed (Enter, or focus leaving);
 * `search` sends each edit, so it filters as typed, and has a clear action. A `secret` empties once what it sent is
 * taken: a secret is never shown back.
 */
export function TextField(props: TextFieldProps): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const kind = () => props.kind ?? 'text';
    const [draft, setDraft] = createSignal(() => props.value);
    let field: HTMLSpanElement | undefined;
    focusesBy(props.focus, () => field?.querySelector('input')?.focus());
    const commit = () => {
        const typed = draft();
        if (typed === props.value) return;
        const until = props.onChange(typed);
        sent(control, until, () => setDraft(props.value));
        if (kind() === 'secret')
            void Promise.resolve(until).then(
                () => setDraft(''),
                () => {},
            );
    };
    const edit = (next: string) => {
        setDraft(next);
        if (kind() === 'search') sent(control, props.onChange(next), () => setDraft(props.value));
    };
    return (
        <Standalone state={control} kit="text-field">
            <span data-kind={kind()} ref={(element) => (field = element)}>
                <InteractTextField
                    {...{
                        get value() {
                            return draft();
                        },
                        get type() {
                            return TYPES[kind()];
                        },
                        get autocomplete() {
                            return kind() === 'secret' ? 'off' : null;
                        },
                        get placeholder() {
                            return props.placeholder === undefined ? null : string(props.placeholder);
                        },
                        get label() {
                            return control.name() ?? null;
                        },
                        get outside() {
                            return control.outside();
                        },
                        get disabled() {
                            return props.disabled === true;
                        },
                        get invalid() {
                            return control.failure() !== null;
                        },
                        onValueChange: edit,
                        onCommit: commit,
                    }}
                />
                <Show when={kind() === 'search' && draft() !== ''}>
                    <Button label={text`Clear`} icon="clear" iconOnly onPress={() => edit('')} />
                </Show>
            </span>
        </Standalone>
    );
}
