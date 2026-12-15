import { For, Show, createSignal, flush, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { TagChips } from '@st/page/tags';
import type { TagChip } from '@st/page/tags';
import { useUi } from '@st/page/context';
import { elementId } from './controls.ts';

export type BulkTagView = { count: number; samples: { name: string; image: string }[]; tags: TagChip[] };
export type BulkTagPorts = {
    input: {
        search(term: string): Promise<{ value: string; thing?: string }[]>;
        choose(name: string): Promise<void>;
        manage(): Promise<void>;
    };
    action(action: 'reset' | 'mutual' | 'importAll' | 'importExisting' | 'remove', id?: string): Promise<void>;
    close(): void;
};
export function createBulkTags() {
    const [view, setView] = createSignal<BulkTagView>({ count: 0, samples: [], tags: [] });
    return { view, show: (value: BulkTagView) => flush(() => setView(value)) };
}
export function BulkTags(props: {
    state: ReturnType<typeof createBulkTags>;
    old: BulkTagPorts;
    input: () => JSX.Element;
    // Put before its elements' ids, as its list's controls' are.
    idPrefix?: string | undefined;
}) {
    const { t } = useUi();
    const id = (name: string) => elementId(props.idPrefix, name);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    let dialog: HTMLDialogElement | undefined;
    onSettled(() => dialog?.showModal());
    onCleanup(() => dialog?.close());
    const run = async (action: Parameters<BulkTagPorts['action']>[0], id?: string) => {
        if (busy()) return;
        setBusy(true);
        setError('');
        try {
            await props.old.action(action, id);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            setBusy(false);
        }
    };
    return (
        <dialog
            id={id('bulk_tag_shadow_popup')}
            class="popup"
            ref={(element) => {
                dialog = element;
            }}
            onCancel={(event) => {
                event.preventDefault();
                if (!busy()) props.old.close();
            }}
        >
            <div id={id('bulk_tag_popup')} class="popup-body">
                <h3>
                    {t('Modify tags')} ({props.state.view().count})
                </h3>
                <p>{t('Add or remove tags shared by all selected characters.')}</p>
                <div id={id('bulk_tags_avatars_block')} class="avatars_inline avatars_inline_small tags tags_inline">
                    <For each={props.state.view().samples}>
                        {(sample) => (
                            <div class="avatar">
                                <img src={sample.image} alt={sample.name} title={sample.name} />
                            </div>
                        )}
                    </For>
                </div>
                <Show when={props.state.view().count > props.state.view().samples.length}>
                    <p>
                        {props.state.view().count - props.state.view().samples.length} {t('more')}
                    </p>
                </Show>
                <div id={id('bulk_tags_div')}>
                    <div class="tag_controls">
                        {props.input()}
                        <button
                            type="button"
                            class="menu_button fa-solid fa-tags"
                            aria-label={t('Manage tags')}
                            onClick={() => {
                                void props.old.input.manage();
                            }}
                        />
                    </div>
                    <div id={id('bulkTagList')} class="tags m-t-1">
                        <TagChips
                            view={{ tags: props.state.view().tags, skipped: 0 }}
                            actions={{
                                remove: (id) => {
                                    void run('remove', id);
                                },
                                expand() {},
                                activate() {},
                            }}
                        />
                    </div>
                </div>
                <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
                <div class="popup-controls">
                    <button
                        id={id('bulk_tag_popup_reset')}
                        type="button"
                        class="menu_button danger-button"
                        disabled={busy()}
                        onClick={() => {
                            void run('reset');
                        }}
                    >
                        {t('Remove all tags')}
                    </button>
                    <button
                        id={id('bulk_tag_popup_remove_mutual')}
                        type="button"
                        class="menu_button danger-button"
                        disabled={busy()}
                        onClick={() => {
                            void run('mutual');
                        }}
                    >
                        {t('Remove shared tags')}
                    </button>
                    <button
                        id={id('bulk_tag_popup_import_all_tags')}
                        type="button"
                        class="menu_button"
                        disabled={busy()}
                        onClick={() => {
                            void run('importAll');
                        }}
                    >
                        {t('Import all tags')}
                    </button>
                    <button
                        id={id('bulk_tag_popup_import_existing_tags')}
                        type="button"
                        class="menu_button"
                        disabled={busy()}
                        onClick={() => {
                            void run('importExisting');
                        }}
                    >
                        {t('Import existing tags')}
                    </button>
                    <button
                        id={id('bulk_tag_popup_cancel')}
                        autofocus
                        type="button"
                        class="menu_button"
                        disabled={busy()}
                        onClick={() => props.old.close()}
                    >
                        {t('Close')}
                    </button>
                </div>
            </div>
        </dialog>
    );
}
