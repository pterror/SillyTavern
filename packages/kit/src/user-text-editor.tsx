import { Show, createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { focusesBy } from './focus.ts';
import { TextView, useKit, useTextString } from './text.tsx';
import type { UserTextEditorDrawn } from './text.tsx';
import type { DocumentEdits, TextDocument, UserTextEditorProps } from './api.ts';

/**
 * User text edited as chat edits a message: by the root's editor (`Kit.userTextEditor`), so chat's grammar, macros
 * and rendering apply. The document's failure shows under it.
 */
export function UserTextEditor(props: UserTextEditorProps): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    const document = untrack(() => props.document);
    const drawer = kit.userTextEditor;
    let drawn: UserTextEditorDrawn | undefined;
    onCleanup(() => {
        if (drawn === undefined) return;
        document.detach();
        drawn.stop();
    });
    const draw = (host: HTMLElement) => {
        drawn = drawer!(host, {
            document,
            voice: untrack(() => props.voice),
            label: untrack(() => string(props.label)),
            placeholder: untrack(() => (props.placeholder === undefined ? '' : string(props.placeholder))),
            find: untrack(() => props.find === true),
            at: untrack(() => props.at),
        });
        document.attach(drawn);
    };
    createEffect(
        () => props.voice,
        (voice) => drawn?.voiced?.(voice),
        { defer: true },
    );
    let root: HTMLElement | undefined;
    focusesBy(
        untrack(() => props.focus),
        () => root?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus(),
    );
    return (
        <div
            ref={(element) => {
                root = element;
            }}
            data-kit="user-text-editor"
            data-grows={untrack(() => props.grows) === true ? '' : undefined}
            data-replaces={untrack(() => props.replaces) === true ? '' : undefined}
        >
            {drawer === undefined ? (
                <Plain document={document} label={string(props.label)} at={untrack(() => props.at)} />
            ) : (
                <div data-part="editor" ref={draw} />
            )}
            <Show when={document.failure?.()}>
                {(why) => (
                    <p data-part="error" role="alert">
                        <TextView text={why()} />
                    </p>
                )}
            </Show>
        </div>
    );
}

// Without the root's editor: a text area whose every edit replaces the whole text it was based on.
function Plain(props: { document: TextDocument; label: string; at: number | undefined }): JSX.Element {
    const document = untrack(() => props.document);
    let base = document.read().text;
    let typed = base;
    let count = 0;
    const [value, setValue] = createSignal(typed);
    const edits: DocumentEdits = {
        unincluded: () => ({
            text: base,
            changes: typed === base ? [] : [{ from: 0, to: base.length, insert: typed, deleted: base }],
        }),
        shown: () => typed,
        latest: () => (count === 0 ? undefined : String(count)),
    };
    document.attach(edits);
    const stop = document.watch(() => {
        const now = document.read();
        if (now.includes !== undefined && now.includes === edits.latest()) base = now.text;
        else if (typed === base) {
            base = typed = now.text;
            setValue(typed);
        }
    });
    onCleanup(() => {
        stop();
        document.detach();
    });
    return (
        <textarea
            ref={(element: HTMLTextAreaElement) => {
                const at = props.at;
                if (at === undefined) return;
                queueMicrotask(() => {
                    element.focus();
                    element.setSelectionRange(at, at);
                });
            }}
            data-part="editor"
            aria-label={props.label}
            value={value()}
            onInput={(event) => {
                typed = event.currentTarget.value;
                count++;
                document.edited();
            }}
        />
    );
}
