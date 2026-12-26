import { Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { TextField as InteractTextField } from '@pterror/interact-solid/2/text-field';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { drafted } from './change.ts';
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
    const own = drafted(control, () => props.value);
    const draft = own.value;
    let field: HTMLSpanElement | undefined;
    focusesBy(props.focus, () => field?.querySelector('input')?.focus());
    const commit = () => {
        if (props.onType !== undefined) return;
        own.send(draft(), (typed) => {
            const until = props.onChange(typed);
            if (kind() === 'secret')
                void Promise.resolve(until).then(
                    () => {
                        own.set('');
                    },
                    () => {},
                );
            return until;
        });
    };
    const edit = (next: string) => {
        if (props.onType !== undefined) {
            own.set(next);
            props.onType(next);
        } else if (kind() === 'search') own.send(next, props.onChange);
        else own.set(next);
    };
    return (
        <Standalone state={control} kit="text-field" onConfirm={props.onConfirm}>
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
                            const shown = props.placeholder ?? (kind() === 'search' ? props.label : undefined);
                            return shown === undefined ? null : string(shown);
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
