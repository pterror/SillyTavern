import { For, Show, createSignal } from 'solid-js';
import { DialogSurface } from '@st/page/dialog';
import { TagChips } from '@st/page/tags';
import type { TagChip } from '@st/page/tags';
import { useUi } from '@st/page/context';

export type ImportView = { name: string; existing: TagChip[]; fresh: TagChip[]; folders: TagChip[] };
export type ImportAnswer = { mode: 'selected' | 'all' | 'existing' | 'none'; names: string[]; remember: boolean };

export function ImportTags(props: { view: ImportView; answer: (value: ImportAnswer | null) => void }) {
    const { t } = useUi();
    const [rows, setRows] = createSignal({
        existing: props.view.existing,
        fresh: props.view.fresh,
        folders: props.view.folders,
    });
    const [remember, setRemember] = createSignal(false);
    const finish = (mode: ImportAnswer['mode']) => {
        const selected =
            mode === 'none'
                ? []
                : mode === 'existing'
                  ? [...rows().existing, ...rows().folders]
                  : [...rows().existing, ...rows().fresh, ...rows().folders];
        props.answer({ mode, names: selected.map((tag) => tag.name), remember: remember() });
    };
    const sections = [
        { key: 'existing', label: 'Existing Tags', id: 'import_existing_tags_list' },
        { key: 'fresh', label: 'New Tags', id: 'import_new_tags_list' },
        { key: 'folders', label: 'Folder Tags', id: 'import_folder_tags_list' },
    ] as const;
    return (
        <DialogSurface
            title={t('Import Tags')}
            wide
            confirm
            okLabel={t('Import')}
            cancelLabel={t('Cancel')}
            onAnswer={(confirmed) => (confirmed ? finish('selected') : props.answer(null))}
            actions={[
                { label: t('Import None'), run: () => finish('none') },
                { label: t('Import All'), run: () => finish('all') },
                { label: t('Import Existing'), run: () => finish('existing') },
            ]}
        >
            <h3>
                {t('Import Tags For ')}
                {props.view.name}
            </h3>
            <p>{t('Remove any tags you do not want to import, then choose an import option.')}</p>
            <For each={sections}>
                {(section) => (
                    <Show when={section.key !== 'folders' || rows().folders.length > 0}>
                        <section id={section.key === 'folders' ? 'folder_tags_block' : undefined}>
                            <h4>{t(section.label)}</h4>
                            <div id={section.id} class="tags tags_reserve_row" data-solid-tags="">
                                <TagChips
                                    view={{ tags: rows()[section.key], skipped: 0 }}
                                    actions={{
                                        remove(id) {
                                            setRows((current) => ({
                                                ...current,
                                                [section.key]: current[section.key].filter((tag) => tag.id !== id),
                                            }));
                                        },
                                        expand() {},
                                        activate() {},
                                    }}
                                />
                            </div>
                        </section>
                    </Show>
                )}
            </For>
            <label class="checkbox_label">
                <input
                    id="import_remember_option"
                    type="checkbox"
                    checked={remember()}
                    onChange={(event) => setRemember(event.currentTarget.checked)}
                />
                {t('Remember my choice')}
            </label>
        </DialogSurface>
    );
}
