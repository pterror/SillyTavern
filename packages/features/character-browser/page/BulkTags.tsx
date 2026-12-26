import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { TagChips } from '@st/page/tags';
import type { TagChip } from '@st/page/tags';
import { useUi } from '@st/page/context';
import { elementId } from './controls.ts';

export type BulkTagView = { count: number; samples: readonly { name: string; image: string }[]; tags: TagChip[] };
export type BulkTagPorts = {
    manage(): void;
    action(action: 'reset' | 'mutual' | 'remove', id?: string): Promise<void>;
    close(): void;
};

export function BulkTags(props: { view: BulkTagView; ports: BulkTagPorts; input: JSX.Element; idPrefix: string }) {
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
            await props.ports.action(action, id);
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
                if (!busy()) props.ports.close();
            }}
        >
            <div id={id('bulk_tag_popup')} class="popup-body">
                <h3>
                    {t('Modify tags')} ({props.view.count})
                </h3>
                <p>{t('Add or remove tags shared by all selected characters.')}</p>
                <div id={id('bulk_tags_avatars_block')} class="avatars_inline avatars_inline_small tags tags_inline">
                    <For each={props.view.samples}>
                        {(sample) => (
                            <div class="avatar">
                                <img src={sample.image} alt={sample.name} title={sample.name} />
                            </div>
                        )}
                    </For>
                </div>
                <Show when={props.view.count > props.view.samples.length}>
                    <p>
                        {props.view.count - props.view.samples.length} {t('more')}
                    </p>
                </Show>
                <div id={id('bulk_tags_div')}>
                    <div class="tag_controls">
                        {props.input}
                        <button
                            type="button"
                            class="menu_button fa-solid fa-tags"
                            aria-label={t('Manage tags')}
                            onClick={() => {
                                props.ports.manage();
                            }}
                        />
                    </div>
                    <div id={id('bulkTagList')} class="tags m-t-1">
                        <TagChips
                            view={{ tags: props.view.tags, skipped: 0 }}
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
                        id={id('bulk_tag_popup_cancel')}
                        autofocus
                        type="button"
                        class="menu_button"
                        disabled={busy()}
                        onClick={() => props.ports.close()}
                    >
                        {t('Close')}
                    </button>
                </div>
            </div>
        </dialog>
    );
}
