import { For, Show, createEffect, createSignal, flush, onCleanup } from 'solid-js';
import { elementSetup } from '@st/page/element';
import { CountSlot } from '@st/page/text-box';
import type { TextCount } from '@st/page/text-box';
import { useUi } from '@st/page/context';
import { Portal } from '@solidjs/web';

export type FieldView = {
    owner: string;
    at: number;
    body: string;
    editing: boolean;
    saving: boolean;
    draft: boolean;
    original: boolean;
    customOriginal: boolean;
    originalBusy: boolean;
    expanded: boolean;
};
export type FieldWidget = { focus(): void; text(): string; save(): Promise<void>; stop(): void };
export type FieldConfig = {
    originalHost: HTMLElement | null;
    id: string;
    controls: HTMLElement;
    host: HTMLElement;
    panel: HTMLElement;
    previewId: string;
    previewClass: string;
    placeholder: string;
    original: boolean;
};
export type FieldPorts = {
    action(
        this: void,
        id: string,
        action: 'edit' | 'confirm' | 'cancel' | 'restore' | 'discard' | 'expand',
        at?: number,
    ): void;
    original(this: void, id: string, checked: boolean): void;
    editAt(this: void, event: MouseEvent, element: HTMLElement): number | null;
    image(this: void, event: MouseEvent, element: HTMLElement): boolean;
    reader(this: void, host: HTMLElement, id: string): { show(text: string): void; stop(): void };
    editor(this: void, host: HTMLElement, id: string, text: string, at: number): FieldWidget;
    count(this: void, host: HTMLElement, id: string): TextCount;
};

export function createCharacterField() {
    const [view, setView] = createSignal<FieldView>({
        owner: '',
        at: 0,
        body: '',
        editing: false,
        saving: false,
        draft: false,
        original: false,
        customOriginal: false,
        originalBusy: false,
        expanded: false,
    });
    return { view, show: (value: FieldView) => flush(() => setView(value)) };
}
type Props = { config: FieldConfig; state: ReturnType<typeof createCharacterField>; old: FieldPorts };

export function CharacterFieldControls(props: Props) {
    const { t } = useUi();
    const view = props.state.view;
    const button = (
        action: 'edit' | 'confirm' | 'cancel' | 'expand',
        className: string,
        label: string,
        icon: string,
    ) => (
        <button
            type="button"
            class={`${className} fa-solid ${icon} right_menu_button`}
            data-for={props.config.id}
            title={t(label)}
            aria-label={t(label)}
            disabled={view().saving || view().originalBusy}
            onClick={() => props.old.action(props.config.id, action)}
        />
    );
    return (
        <>
            <CountSlot
                class="character_field_count"
                count={(host) => props.old.count(host, props.config.id)}
                text={() => view().body}
            />
            <Show when={props.config.original}>
                <Portal mount={props.config.originalHost ?? props.config.controls}>
                    <label
                        class="checkbox_label field_include_original_label"
                        title={t(
                            view().customOriginal
                                ? 'Edit the {{original}} macro in the text to change its placement.'
                                : props.config.id === 'system_prompt_textarea'
                                  ? 'Prepend {{original}} to include the default System Prompt before this text.'
                                  : 'Prepend {{original}} to include the default Post-History Instructions before this text.',
                        )}
                    >
                        <input
                            type="checkbox"
                            class="field_include_original"
                            data-for={props.config.id}
                            checked={view().original}
                            disabled={view().editing || view().customOriginal || view().originalBusy}
                            onChange={(event) => props.old.original(props.config.id, event.currentTarget.checked)}
                        />
                        <span>
                            {t(
                                props.config.id === 'system_prompt_textarea'
                                    ? 'Include default System Prompt first'
                                    : 'Include default Post-History Instructions first',
                            )}
                        </span>
                    </label>
                </Portal>
            </Show>
            <span class="field_edit_states">
                <span class="field_edit_state" inert={view().editing}>
                    {button('edit', 'field_edit_toggle', 'Edit', 'fa-pencil')}
                </span>
                <span class="field_edit_state" inert={!view().editing}>
                    {button('confirm', 'field_edit_done', 'Confirm', 'fa-check')}
                    {button('cancel', 'field_edit_cancel', 'Cancel', 'fa-xmark')}
                </span>
            </span>
            {button(
                'expand',
                'field_maximize',
                view().expanded ? 'Restore' : 'Expand the editor',
                view().expanded ? 'fa-minimize' : 'fa-maximize',
            )}
        </>
    );
}

export function CharacterField(props: Props) {
    const { t } = useUi();
    const view = props.state.view;
    createEffect(
        () => [view().editing, view().saving] as const,
        ([editing, saving]) => {
            props.config.panel.classList.toggle('field_editing', editing);
            props.config.panel.classList.toggle('field_edit_saving', saving);
        },
    );
    onCleanup(() => {
        props.config.panel.classList.remove('field_editing', 'field_edit_saving');
    });
    const edit = (event: MouseEvent) => {
        if (props.old.image(event, event.currentTarget as HTMLElement)) return;
        const at = props.old.editAt(event, event.currentTarget as HTMLElement);
        if (at !== null) props.old.action(props.config.id, 'edit', at);
    };
    return (
        <For each={[view().owner]}>
            {() => (
                <>
                    <Show when={view().draft && !view().editing}>
                        <div class="field_draft_notice">
                            <span>{t("You have an edit of this field that wasn't saved.")}</span>
                            <button
                                type="button"
                                class="menu_button field_draft_restore"
                                onClick={() => props.old.action(props.config.id, 'restore')}
                            >
                                {t('Restore it')}
                            </button>
                            <button
                                type="button"
                                class="menu_button field_draft_discard"
                                onClick={() => props.old.action(props.config.id, 'discard')}
                            >
                                {t('Discard it')}
                            </button>
                        </div>
                    </Show>
                    <div
                        id={props.config.previewId}
                        class={[props.config.previewClass, { field_preview_empty: view().body === '' }]}
                        data-for={props.config.id}
                        hidden={view().editing}
                        onClick={edit}
                        onDblClick={edit}
                    >
                        <Show
                            when={!view().editing && view().body !== ''}
                            fallback={view().editing ? '' : props.config.placeholder}
                        >
                            <Reader {...props} />
                        </Show>
                    </div>
                    <Show when={view().editing}>
                        <Editor {...props} />
                    </Show>
                </>
            )}
        </For>
    );
}

function Reader(props: Props) {
    const host = (<div />) as HTMLDivElement;
    const reader = props.old.reader(host, props.config.id);
    createEffect(
        () => props.state.view().body,
        (text) => {
            reader.show(text);
        },
    );
    onCleanup(() => reader.stop());
    return host;
}
function Editor(props: Props) {
    return (
        <div
            class="character-field-editor-host"
            ref={elementSetup<HTMLDivElement>((host) => {
                const editor = props.old.editor(host, props.config.id, props.state.view().body, props.state.view().at);
                return () => editor.stop();
            })}
        />
    );
}
