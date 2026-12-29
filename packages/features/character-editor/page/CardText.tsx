/** @jsxImportSource @st/kit */
import { createMemo, createSignal, untrack } from 'solid-js';
import { Button, Edit, Show, UserText, UserTextEditor } from '@st/kit';
import type { FieldWriter } from '@st/page/shared-document';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Voice } from '@st/protocol/voice';

/**
 * A text of the card, read as it is drawn where it is used until it is edited: a press on it begins the edit at the
 * place pressed, Edit at its end. An empty one has nothing to read, so it is its editor. `source`: the stored text.
 * `at`: for a text that is new, where its caret starts as it is drawn.
 */
export function CardText(props: {
    writer: FieldWriter;
    source: string;
    voice: Voice;
    label: Text;
    placeholder: Text;
    find?: boolean | undefined;
    at?: number | undefined;
}) {
    const { editing, document } = untrack(() => props.writer);
    // Whether it was empty as its edit began: what is typed into an empty one is stored at once, and its editor would
    // be drawn anew, without focus, if that made it one that is read.
    const isBlank = createMemo<boolean>((was) => (editing.isOpen() && was !== undefined ? was : props.source === ''));
    // Where the caret starts in the editor of an edit begun from the text read.
    const [caret, setCaret] = createSignal(0);
    const edit = (at?: number) => {
        setCaret(at ?? untrack(() => props.source.length));
        editing.begin();
    };
    return (
        <Show
            when={isBlank()}
            fallback={
                <Edit of={editing} row={<Button label={text`Edit`} icon="edit" iconOnly onPress={() => edit()} />}>
                    {/* Stays while it is edited: its editor takes its place once drawn (`replaces`). */}
                    <UserText
                        source={props.source as Data}
                        voice={props.voice}
                        onPress={editing.isOpen() ? undefined : edit}
                    />
                    <Show when={editing.isOpen()}>
                        <UserTextEditor
                            label={props.label}
                            placeholder={props.placeholder}
                            document={document}
                            voice={props.voice}
                            find={props.find === true}
                            at={untrack(caret)}
                            replaces
                        />
                    </Show>
                </Edit>
            }
        >
            <Edit of={editing}>
                <UserTextEditor
                    label={props.label}
                    placeholder={props.placeholder}
                    document={document}
                    voice={props.voice}
                    find={props.find === true}
                    at={untrack(() => props.at)}
                />
            </Edit>
        </Show>
    );
}
