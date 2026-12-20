import { Show, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { RichTextField } from '@pterror/interact-solid/2/rich-text-field';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { sent } from './change.ts';
import type { OnChange } from './change.ts';
import { Standalone, useControl } from './field.tsx';
import { TextView, useTextString } from './text.tsx';

export type Syntax = 'plain' | 'prompt' | 'json' | 'css' | 'yaml' | 'grammar' | 'tokens';

const BUILT_IN: Partial<Record<Syntax, (typed: string) => Text | null>> = {
    json: (typed) => {
        if (typed.trim() === '') return null;
        try {
            JSON.parse(typed);
            return null;
        } catch {
            return text`Not valid JSON.`;
        }
    },
};

/**
 * Several lines of text, sent when committed (focus leaving). `validate` (and `json`'s own check) refuses a text with
 * its error, which is shown and not sent. A syntax's highlighting is the app's to give; until it does, every syntax
 * edits as plain text, the code ones monospaced.
 */
export function TextEditor(props: {
    label?: Text | undefined;
    value: string;
    syntax?: Syntax | undefined;
    placeholder?: Text | undefined;
    disabled?: boolean | undefined;
    validate?: ((typed: string) => Text | null) | undefined;
    onChange: OnChange<string>;
}): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const [draft, setDraft] = createSignal(() => props.value);
    const invalid = createMemo(() => props.validate?.(draft()) ?? BUILT_IN[props.syntax ?? 'plain']?.(draft()) ?? null);
    const commit = () => {
        if (invalid() !== null || draft() === props.value) return;
        sent(control, props.onChange(draft()), () => setDraft(props.value));
    };
    return (
        <Standalone state={control} kit="text-editor">
            <span data-syntax={props.syntax ?? 'plain'}>
                <RichTextField
                    {...{
                        multiline: true,
                        get value() {
                            return draft();
                        },
                        get label() {
                            return control.name() ?? null;
                        },
                        get outside() {
                            return control.outside();
                        },
                        get placeholder() {
                            return props.placeholder === undefined ? null : string(props.placeholder);
                        },
                        get disabled() {
                            return props.disabled === true;
                        },
                        get invalid() {
                            return invalid() !== null || control.failure() !== null;
                        },
                        onValueChange: (next: string) => {
                            setDraft(next);
                        },
                        onCommit: commit,
                    }}
                />
            </span>
            <Show when={invalid()}>
                {(why) => (
                    <span data-part="note" role="alert">
                        <TextView text={why()} />
                    </span>
                )}
            </Show>
        </Standalone>
    );
}
