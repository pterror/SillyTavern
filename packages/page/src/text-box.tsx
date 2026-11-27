import { Show, createEffect, createSignal, flush, onCleanup } from 'solid-js';
import { elementSetup } from './element.ts';
import { useUi } from './context.ts';

// A view's count of the text it holds, and the tokenizer that counted it, as the page's other counts name theirs.
export type Counted = { text: string; count: number | null; key: string | null };

// The count of a shown text: `show` takes the text shown now and, from a view that carries one, the count of the text
// it holds.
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
    // `draft`: a text no request saves, counted on its own.
    count(this: void, host: HTMLElement, options?: { draft?: boolean }): TextCount;
};

// Where a text's count is drawn, the same while the text is read and while it is edited. `counted`: the count a view
// carries of the text it holds.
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

/** A prompt's controls and widget lifetime; persistence enters through explicit value writes. */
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
