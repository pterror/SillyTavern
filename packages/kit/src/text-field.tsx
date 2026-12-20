import { Show, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { TextField as InteractTextField } from '@pterror/interact-solid/2/text-field';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { sent } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { useTextString } from './text.tsx';

const TYPES = { text: 'text', search: 'search', secret: 'password' } as const;

/**
 * One line of text. `text` and `secret` (masked) send what was typed when it is committed (Enter, or focus leaving);
 * `search` sends each edit, so it filters as typed, and has a clear action.
 */
export function TextField(props: {
    label?: Text | undefined;
    kind?: 'text' | 'search' | 'secret' | undefined;
    value: string;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
}): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const kind = () => props.kind ?? 'text';
    const [draft, setDraft] = createSignal(() => props.value);
    const commit = () => {
        const typed = draft();
        if (typed === props.value) return;
        sent(control, props.onChange(typed), () => setDraft(props.value));
    };
    const edit = (next: string) => {
        setDraft(next);
        if (kind() === 'search') sent(control, props.onChange(next), () => setDraft(props.value));
    };
    return (
        <Standalone state={control} kit="text-field">
            <span data-kind={kind()}>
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
