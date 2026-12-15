import { elementSetup } from '@st/page/element';
import type { EditorOptions, OldPage } from './ports.ts';
import type { FieldWriter } from './writer.ts';

// A text's editor (the shared one, chat-text/editor.js), its edits written by `writer`; `find`: whether it has find and
// replace, which only the long texts have.
export function FieldBox(props: {
    avatar: string;
    kind: EditorOptions['kind'];
    label: string;
    placeholder: string;
    find?: boolean;
    writer: FieldWriter;
    old: OldPage;
    undo: () => void;
    redo: () => void;
}) {
    return (
        <div
            class="character-editor-field"
            ref={elementSetup<HTMLDivElement>((host) => {
                const editor = props.old.editor(host, {
                    avatar: props.avatar,
                    kind: props.kind,
                    label: props.label,
                    placeholder: props.placeholder,
                    find: props.find === true,
                    text: props.writer.port,
                    edited: () => props.writer.edited(),
                    undo: props.undo,
                    redo: props.redo,
                });
                props.writer.attach(editor);
                return () => {
                    props.writer.detach();
                    editor.stop();
                };
            })}
        />
    );
}
