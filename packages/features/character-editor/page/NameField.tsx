/** @jsxImportSource @st/kit */
import { Edit, Field, TextField } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import type { HeldEdit } from '@st/page/held-edit';

/** The character's name, changed once its editing is done. */
export function NameField(props: { name: HeldEdit; placeholder?: Text }) {
    return (
        <Field label={text`Name`}>
            <Edit of={props.name.edit} line>
                <TextField
                    value={props.name.value()}
                    placeholder={props.placeholder}
                    focus={props.name.focus}
                    onType={props.name.type}
                    onChange={() => undefined}
                    onConfirm={() => props.name.edit.left(Promise.resolve())}
                />
            </Edit>
        </Field>
    );
}
