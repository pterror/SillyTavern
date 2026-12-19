import { Show, createEffect, createSignal, flush, onCleanup } from 'solid-js';
import { elementSetup } from './element.ts';
import { useUi } from './context.ts';

// Server-side count of `text`; `key` names the tokenizer, as other page counts do.
export type Counted = { text: string; count: number | null; key: string | null };

// `show` takes the displayed text and, if the view carries one, its precomputed count.
export type TextCount = {
    show(text: string, counted?: Counted): void;
    stop(): void;
};

export type TextBoxPorts = {
    changed(this: void, text: string): void;
    editAt(this: void, event: MouseEvent, element: HTMLElement): number | null;
    image(this: void, event: MouseEvent, element: HTMLElement): boolean;
    reader(this: void, host: HTMLElement): { show(text: string): void; stop(): void };
    editor(
        this: void,
        host: HTMLElement,
        text: string,
        at: number,
        changed: (text: string) => void,
        done: () => void,
    ): {
        update(text: string): void;
        stop(): void;
    };
    // `draft`: text that is never saved, so it is counted locally.
    count(this: void, host: HTMLElement, options?: { draft?: boolean }): TextCount;
};

// Count display shared by the reader and the editor. `counted`: precomputed count carried by the view.
export function CountSlot(props: {
    class: string;
    count: (host: HTMLElement) => TextCount;
    text: () => string;
    counted?: () => Counted;
}) {
    let count: TextCount | undefined;
    createEffect(
        () => [props.text(), props.counted?.()] as const,
        ([text, counted]) => {
            count?.show(text, counted);
        },
    );
    return (
        <span
            class={props.class}
            ref={elementSetup<HTMLSpanElement>((host) => {
                const made = props.count(host);
                count = made;
                made.show(props.text(), props.counted?.());
                return () => {
                    count = undefined;
                    made.stop();
                };
            })}
        />
    );
}

export function createTextBox(initial: string) {
    const [text, setText] = createSignal(initial);
    let value = initial;
    const editors = new Set<(text: string) => void>();
    return {
        text,
        read: () => value,
        show(this: void, next: string) {
            value = next;
            flush(() => setText(next));
            for (const update of editors) update(next);
        },
        bind(update: (text: string) => void) {
            editors.add(update);
            update(value);
            return () => {
                editors.delete(update);
            };
        },
    };
}
type State = ReturnType<typeof createTextBox>;
type Props = { state: State; placeholder: string; old: TextBoxPorts };

/** Prompt controls and widget lifetime. Persistence happens only through `old.changed`. */
export function TextBox(props: Props) {
    const { t } = useUi();
    const [editing, setEditing] = createSignal<{ text: string; at: number } | null>(null);
    const write = (text: string) => {
        props.state.show(text);
        props.old.changed(text);
    };
    const end = (revert = false) => {
        const current = editing();
        if (current === null) return;
        flush(() => setEditing(null));
        if (revert && props.state.read() !== current.text) write(current.text);
    };
    const begin = (at: number) => {
        if (editing() === null) setEditing({ text: props.state.read(), at });
    };
    const edit = (event: MouseEvent) => {
        if (props.old.image(event, event.currentTarget as HTMLElement)) return;
        const at = props.old.editAt(event, event.currentTarget as HTMLElement);
        if (at !== null) begin(at);
    };
    return (
        <>
            <div class="text_box_bar">
                <CountSlot class="text_box_count" count={props.old.count} text={props.state.text} />
                <Show
                    when={editing() === null}
                    fallback={
                        <>
                            <button
                                type="button"
                                class="fa-solid fa-check right_menu_button"
                                title={t('Confirm')}
                                aria-label={t('Confirm')}
                                onClick={() => end()}
                            />
                            <button
                                type="button"
                                class="fa-solid fa-xmark right_menu_button"
                                title={t('Cancel')}
                                aria-label={t('Cancel')}
                                onClick={() => end(true)}
                            />
                        </>
                    }
                >
                    <button
                        type="button"
                        class="fa-solid fa-pencil right_menu_button"
                        title={t('Edit')}
                        aria-label={t('Edit')}
                        onClick={() => begin(0)}
                    />
                </Show>
            </div>
            <Show when={editing()}>
                {(current) => (
                    <div
                        class="text_box_editor_host"
                        ref={elementSetup<HTMLDivElement>((host) => {
                            const editor = props.old.editor(host, current().text, current().at, write, () => end());
                            const unbind = props.state.bind((text) => editor.update(text));
                            return () => {
                                unbind();
                                editor.stop();
                            };
                        })}
                    />
                )}
            </Show>
            <div
                class={[
                    'text_box_view field_preview macro_preview_content mes_text',
                    { field_preview_empty: props.state.text() === '' },
                ]}
                hidden={editing() !== null}
                onClick={edit}
                onDblClick={edit}
            >
                <Show
                    when={editing() === null && props.state.text() !== ''}
                    fallback={editing() === null ? props.placeholder : ''}
                >
                    <Reader {...props} />
                </Show>
            </div>
        </>
    );
}

function Reader(props: Props) {
    const host = (<div />) as HTMLDivElement;
    const reader = props.old.reader(host);
    createEffect(
        () => props.state.text(),
        (text) => {
            reader.show(text);
        },
    );
    onCleanup(() => reader.stop());
    return host;
}
